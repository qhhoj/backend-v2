import { Inject, Injectable, Logger } from '@nestjs/common';
import { unique } from '@libs/common';
import { Resume_Action } from '@libs/judge-proto';
import type { AssignmentRef, GenerationDone, Resume } from '@libs/judge-proto';
import { BRIDGE_TIMINGS } from '../bridge-timings';
import type { BridgeTimings } from '../bridge-timings';
import type { JudgeAccess } from '../judges/judges.repository';
import type { ResumeCandidate } from '../link/messages';
import { GenerationsService } from '../generations/generations.service';
import { RunsService } from '../submissions/runs.service';
import type { Claimed, GraceOutcome } from '../submissions/runs.service';
import { SubmissionsRepository } from '../submissions/submissions.repository';
import { DispatchQueue } from './dispatch-queue';
import { GraceRegistry } from './grace';
import { GRACE_CLOCK, TIMER_CLOCK } from '../clock';
import type { GraceClock } from '../clock';
import type { GraceEntry } from './grace';
import { RunDeadlines } from './run-deadlines';
import type { RunBudget } from './run-deadlines';
import {
  freeSlots,
  mayStartGeneration,
  nextFor,
  pickJudge,
  windingKey,
} from './slots';
import type { DispatchTarget, QueuedSubmission } from './slots';

/** The Welcome's resume list, and the runs to abort right after it (an abort the api sent during the grace). */
export interface ResumePlan {
  resume: Resume[];
  abort: AssignmentRef[];
}

/** `<submissionId> gen <generation>`, for log lines. */
const runOf = (ref: AssignmentRef): string =>
  `${ref.submissionId} gen ${ref.generation}`;

const GRACE_OUTCOME_TEXT: Record<GraceOutcome, string> = {
  requeued: 'requeued',
  failed: 'internal error (second judge loss)',
  aborted: 'aborted (the user aborted it meanwhile)',
  stale: 'nothing to do (the row moved on)',
};

/**
 * A run resumed after a bridge restart whose row gives no budget (problem gone,
 * or Started stored before its case count was kept) assumes this time limit and
 * no case count.
 */
const UNKNOWN_RUN_BUDGET: RunBudget = { timeLimitSeconds: 20, caseCount: null };

/**
 * A session between Hello and `register`. `reading` stops a resync from
 * requeueing listed runs whose rows are still being read. Its runs join
 * `inFlight` only once resumed.
 */
interface Resuming {
  judge: DispatchTarget;
  plan: ResumePlan | null;
  reading: Map<string, AssignmentRef>;
}

/**
 * The in-memory view of judges, runs and queue. Mongo stays the truth, so
 * nothing is sent before the claim moves the row from QU to P.
 */
@Injectable()
export class DispatcherService {
  private readonly logger = new Logger(DispatcherService.name);
  private readonly judges = new Map<string, DispatchTarget>();
  private readonly queue = new DispatchQueue();
  /** Sessions still in their handshake, by judge name. */
  private readonly resuming = new Map<string, Resuming>();
  private readonly grace: GraceRegistry;
  /**
   * `windingKey`s of held runs the api aborted, until they leave their session:
   * a run that enters grace carries the abort even when its Abort reached a
   * stream already dead.
   */
  private readonly abortsRequested = new Set<string>();
  private stopped = false;
  private readonly deadlines: RunDeadlines;

  constructor(
    private readonly submissions: SubmissionsRepository,
    private readonly runs: RunsService,
    private readonly generations: GenerationsService,
    @Inject(BRIDGE_TIMINGS) private readonly timings: BridgeTimings,
    @Inject(GRACE_CLOCK) graceClock: GraceClock = TIMER_CLOCK,
  ) {
    this.deadlines = new RunDeadlines(timings);
    this.grace = new GraceRegistry(
      timings.resumeGraceMs,
      (entry) => void this.graceExpired(entry),
      graceClock,
    );
  }

  /**
   * Replaces an earlier session, then resumes each listed run that Mongo still
   * assigns to this judge and generation, and drops the others.
   */
  async resume(
    judge: DispatchTarget,
    listed: ResumeCandidate[],
  ): Promise<ResumePlan> {
    this.replace(judge);
    const plan: ResumePlan = { resume: [], abort: [] };
    const reading = new Map(listed.map(({ ref }) => [windingKey(ref), ref]));
    const resuming: Resuming = { judge, plan, reading };
    this.resuming.set(judge.name, resuming);
    try {
      for (const { ref } of listed)
        await this.resumeOne(judge, ref, plan, reading);
    } finally {
      reading.clear();
    }
    // replaced meanwhile: the newer handshake decides what expires
    if (judge.isClosed) return plan;
    const listedIds = new Set(listed.map(({ ref }) => ref.submissionId));
    for (const entry of this.grace.of(judge.name))
      if (!listedIds.has(entry.ref.submissionId))
        this.grace.expireNow(entry.ref.submissionId);
    // the session sends Welcome in this same turn: later aborts go to the judge directly
    resuming.plan = null;
    return plan;
  }

  /** The judge said Hello and got its Welcome: it takes work from now on. */
  async register(judge: DispatchTarget): Promise<void> {
    if (judge.isClosed) return;
    this.endHandshake(judge);
    this.replace(judge);
    this.judges.set(judge.name, judge);
    await this.offerWork(judge);
  }

  /**
   * Safe to repeat on each resync. A changed entry, such as a rejudge, replaces
   * the old one and voids a run still held for that row.
   */
  async enqueue(submissions: QueuedSubmission[]): Promise<void> {
    for (const submission of submissions) await this.enqueueOne(submission);
  }

  /** A judge with a free slot takes queued work until its slots are full or nothing fits. */
  async offerWork(judge: DispatchTarget): Promise<void> {
    while (this.takesWork(judge)) {
      const next = nextFor(judge, this.queue.ordered(), this.connected());
      if (!next) break;
      this.queue.remove(next.id);
      await this.dispatch(judge, next);
    }
    await this.offerGenerations(judge);
  }

  /**
   * Submissions come first: a generation starts only when none waits for this
   * judge and it keeps a free slot (`mayStartGeneration`).
   */
  private async offerGenerations(judge: DispatchTarget): Promise<void> {
    while (
      this.takesWork(judge) &&
      this.generations.hasQueuedFor(judge) &&
      mayStartGeneration(
        judge,
        nextFor(judge, this.queue.ordered(), this.connected()) !== null,
      )
    )
      await this.generations.startFor(judge);
  }

  /** Queued generation rows (all of them, or the ids a command named) join the queue and are offered to every judge. */
  async enqueueGenerations(ids?: string[]): Promise<void> {
    await this.generations.enqueueQueued(ids);
    for (const judge of this.connected()) await this.offerWork(judge);
  }

  /**
   * Resync tick: queued generations no command announced are picked up, running
   * ones no live session holds fail, and rows past their retention go with
   * their files.
   */
  async resyncGenerations(): Promise<void> {
    await this.generations.resync(() => this.heldGenerationIds());
    await this.enqueueGenerations();
  }

  /** The judge's GenerationDone: the row is marked and the slot is free for the next work. */
  async generationDone(
    judge: DispatchTarget,
    message: GenerationDone,
  ): Promise<void> {
    await this.generations.done(judge, message);
    await this.offerWork(judge);
  }

  /** Generation ids a registered or handshaking session holds; the resync fails running rows outside this set. */
  heldGenerationIds(): Set<string> {
    return GenerationsService.heldIds(this.sessions());
  }

  /**
   * The run ended (its Final was stored, or the row moved on): the slot is
   * free. After a RETRY the judge may not take the row again until the next
   * resync tick.
   */
  async runEnded(
    judge: DispatchTarget,
    ref: AssignmentRef,
    { retried }: { retried: boolean },
  ): Promise<void> {
    if (judge.inFlight.get(ref.submissionId) === ref.generation)
      judge.inFlight.delete(ref.submissionId);
    this.abortsRequested.delete(windingKey(ref));
    this.clearDeadline(ref);
    if (retried) {
      const rows = await this.submissions.loadQueued([ref.submissionId]);
      await this.enqueue(
        rows.map((row) => ({ ...row, retryBannedJudges: [judge.name] })),
      );
    }
    await this.offerWork(judge);
  }

  /**
   * The session could not store the Final. The judge has finished the run, so
   * the slot is free at once, because no other Final follows.
   */
  async finalNotStored(
    judge: DispatchTarget,
    ref: AssignmentRef,
  ): Promise<void> {
    if (judge.inFlight.get(ref.submissionId) !== ref.generation) return;
    const abortRequested = this.abortsRequested.has(windingKey(ref));
    judge.inFlight.delete(ref.submissionId);
    this.abortsRequested.delete(windingKey(ref));
    this.clearDeadline(ref);
    if (abortRequested)
      await this.graceExpired({ ref, judgeName: judge.name, abortRequested });
    else await this.requeueUnstored(judge, ref);
    await this.offerWork(judge);
  }

  /**
   * If this write fails too, the resync requeues the run, because no session
   * holds it any more.
   */
  private async requeueUnstored(
    judge: DispatchTarget,
    ref: AssignmentRef,
  ): Promise<void> {
    try {
      if (await this.runs.requeueUnstored(ref, judge.name))
        await this.dispatchRequeued(ref.submissionId);
    } catch (error) {
      this.logger.error(
        `Requeuing submission ${runOf(ref)} after its lost Final failed, the resync requeues it: ${(error as Error).message}`,
      );
    }
  }

  /** Whether the api aborted this held run: its judge's Final RETRY then ends it AB instead of requeuing it. */
  isAbortRequested(ref: AssignmentRef): boolean {
    return this.abortsRequested.has(windingKey(ref));
  }

  /**
   * Releases only this run, without spending a requeue. Its slot stays taken in
   * `winding` until the judge sends `Final{ABORTED}`.
   */
  async acceptTimedOut(
    judge: DispatchTarget,
    ref: AssignmentRef,
  ): Promise<void> {
    // still tracked: the release publishes `queued`
    if (!this.keepSlotWinding(judge, ref)) return;
    this.logger.warn(
      `Judge ${judge.name} did not accept submission ${runOf(ref)} in time; aborted and requeued`,
    );
    judge.abort(ref);
    if (await this.runs.release(ref, judge.name))
      await this.enqueue(await this.submissions.loadQueued([ref.submissionId]));
    else this.runs.forget(ref);
    await this.offerWork(judge);
  }

  /**
   * The judge never took the run, so no requeue is spent. The judge gets no
   * retry of it until the next resync, in case the slot count is wrong.
   */
  async slotsRefused(judge: DispatchTarget, ref: AssignmentRef): Promise<void> {
    if (judge.inFlight.get(ref.submissionId) !== ref.generation) return;
    const abortRequested = this.abortsRequested.has(windingKey(ref));
    judge.inFlight.delete(ref.submissionId);
    this.abortsRequested.delete(windingKey(ref));
    this.clearDeadline(ref);
    this.logger.warn(
      `Judge ${judge.name} had no free slot for submission ${runOf(ref)}; ${abortRequested ? 'aborted' : 'requeued'}`,
    );
    if (abortRequested)
      return this.graceExpired({ ref, judgeName: judge.name, abortRequested });
    if (!(await this.runs.release(ref, judge.name)))
      return this.runs.forget(ref);
    const rows = await this.submissions.loadQueued([ref.submissionId]);
    await this.enqueue(
      rows.map((row) => ({ ...row, retryBannedJudges: [judge.name] })),
    );
  }

  /**
   * judge-v2 frees a slot only when the run's process returns, so a run the
   * bridge lets go keeps its slot until `Final`. False when the judge does not
   * hold that generation.
   */
  windDown(judge: DispatchTarget, ref: AssignmentRef): boolean {
    if (!this.keepSlotWinding(judge, ref)) return false;
    this.runs.forget(ref);
    return true;
  }

  /** Moves a held run to `winding`; its events stay tracked. */
  private keepSlotWinding(judge: DispatchTarget, ref: AssignmentRef): boolean {
    if (judge.inFlight.get(ref.submissionId) !== ref.generation) return false;
    judge.inFlight.delete(ref.submissionId);
    this.abortsRequested.delete(windingKey(ref));
    this.clearDeadline(ref);
    this.startWinding(judge, ref);
    return true;
  }

  /** The slot stays taken until the judge's `Final`; one that does not come is only reported. */
  private startWinding(judge: DispatchTarget, ref: AssignmentRef): void {
    const key = windingKey(ref);
    judge.winding.add(key);
    setTimeout(() => {
      if (judge.winding.has(key))
        this.logger.warn(
          `Judge ${judge.name} still holds a slot for aborted submission ${runOf(ref)}; reconnecting the judge frees it`,
        );
    }, this.timings.runMarginMs).unref();
  }

  /**
   * Starts the run's deadline: a judge that keeps answering pings but never
   * sends `Final` would hold the slot and the row for ever.
   */
  private armDeadline(
    judge: DispatchTarget,
    ref: AssignmentRef,
    timeLimitSeconds: number,
  ): void {
    this.deadlines.arm(windingKey(ref), timeLimitSeconds, () =>
      this.onDeadline(judge, ref),
    );
  }

  /**
   * The judge's applied Started names the case count: the run's deadline
   * restarts from now with an allowance per case (never shorter than the
   * Assign's), so a long legitimate run is not taken away.
   */
  runStarted(
    judge: DispatchTarget,
    ref: AssignmentRef,
    caseCount: number,
  ): void {
    if (judge.inFlight.get(ref.submissionId) !== ref.generation) return;
    this.deadlines.started(windingKey(ref), caseCount, () =>
      this.onDeadline(judge, ref),
    );
  }

  private onDeadline(judge: DispatchTarget, ref: AssignmentRef): void {
    void this.deadlineExpired(judge, ref);
  }

  private clearDeadline(ref: AssignmentRef): void {
    this.deadlines.clear(windingKey(ref));
  }

  /**
   * Treats an overdue run like a lost judge. A run whose Final is being stored
   * is left alone, because the judge has finished it.
   */
  private async deadlineExpired(
    judge: DispatchTarget,
    ref: AssignmentRef,
  ): Promise<void> {
    if (judge.settling.has(windingKey(ref))) return;
    // read before `windDown` forgets it
    const abortRequested = this.abortsRequested.has(windingKey(ref));
    if (!this.windDown(judge, ref)) return this.clearDeadline(ref);
    this.logger.warn(
      `Judge ${judge.name} did not finish submission ${runOf(ref)} before its deadline; aborted`,
    );
    judge.abort(ref);
    await this.graceExpired({
      ref,
      judgeName: judge.name,
      abortRequested,
    });
  }

  /** The judge's `Final` for a winding run: nothing is written, the slot is free. */
  async windingEnded(judge: DispatchTarget, ref: AssignmentRef): Promise<void> {
    if (judge.winding.delete(windingKey(ref))) await this.offerWork(judge);
  }

  /**
   * The session's runs wait in grace. While the bridge stops, the rows stay P
   * or G, so they can be resumed later.
   */
  async judgeLost(judge: DispatchTarget): Promise<void> {
    if (this.stopped) return;
    if (this.judges.get(judge.name) === judge) this.judges.delete(judge.name);
    this.endHandshake(judge);
    this.holdInGrace(judge);
    await this.generations.judgeLost(judge);
    for (const other of this.connected()) await this.offerWork(other);
  }

  /**
   * A queued run is only dropped, because the api has already written AB. A run
   * that is still being claimed is not reached, so the user must abort again.
   */
  abort(submissionId: string): void {
    for (const judge of this.judges.values()) {
      const generation = judge.inFlight.get(submissionId);
      if (!generation) continue;
      const ref = { submissionId, generation };
      this.abortsRequested.add(windingKey(ref));
      return judge.abort(ref);
    }
    if (this.abortResumed(submissionId)) return;
    if (this.grace.requestAbort(submissionId)) return;
    this.queue.remove(submissionId);
  }

  async setDisabled(name: string, isDisabled: boolean): Promise<void> {
    for (const judge of this.sessions()) {
      if (judge.name !== name) continue;
      judge.isDisabled = isDisabled;
      await this.offerWork(judge);
    }
  }

  /**
   * Applies blocks, key changes and disables whose commands were lost. A
   * session registered after the read waits for the next tick. Returns the
   * names dropped.
   */
  async reconcile(
    read: DispatchTarget[],
    access: JudgeAccess[],
  ): Promise<string[]> {
    const byName = new Map(access.map((judge) => [judge.name, judge]));
    const dropped: string[] = [];
    for (const judge of read) {
      const { name } = judge;
      if (this.judges.get(name) !== judge) continue;
      const stored = byName.get(name);
      if (
        !stored ||
        stored.isBlocked ||
        stored.authKeyHash !== judge.authKeyHash
      ) {
        judge.disconnect({
          isForced: true,
          reason: 'blocked, deleted or key rotated',
        });
        dropped.push(name);
      } else if (stored.isDisabled !== judge.isDisabled)
        await this.setDisabled(name, stored.isDisabled);
    }
    return dropped;
  }

  disconnect(name: string, { isForced }: { isForced: boolean }): void {
    this.judges
      .get(name)
      ?.disconnect({ isForced, reason: 'disconnected by an admin' });
  }

  /** Resync tick: the queue becomes what Mongo holds now, which also ends RETRY bans; then every
   * judge is offered work, as a row's backoff may have passed. */
  async resyncQueue(): Promise<void> {
    const waiting = [...this.queue.ordered()];
    const rows = await this.submissions.loadQueued();
    const stored = new Set(rows.map((row) => row.id));
    // an entry queued during the read is newer than the read, so it stays
    for (const entry of waiting)
      if (!stored.has(entry.id) && this.queue.get(entry.id) === entry)
        this.queue.remove(entry.id);
    await this.enqueue(rows);
    for (const judge of this.connected()) await this.offerWork(judge);
  }

  /** The registered session of a judge, for FetchSource. */
  sessionOf(name: string): DispatchTarget | undefined {
    return this.judges.get(name);
  }

  hasQueued(submissionId: string): boolean {
    return this.queue.has(submissionId);
  }

  connectedNames(): string[] {
    return [...this.judges.keys()];
  }

  /** Registered sessions now, for a resync that reads their judge rows before it calls `reconcile`. */
  registeredSessions(): DispatchTarget[] {
    return [...this.judges.values()];
  }

  /**
   * Runs a registered or handshaking judge holds (a claim in flight included),
   * runs a handshaking judge is still reading to resume, and runs waiting in
   * grace: the resync never requeues these.
   */
  heldIds(): string[] {
    const live = this.sessions().flatMap((judge) => [...judge.inFlight.keys()]);
    const reading = [...this.resuming.values()].flatMap(({ reading }) =>
      [...reading.values()].map((ref) => ref.submissionId),
    );
    return [...live, ...reading, ...this.grace.ids()];
  }

  queuedIds(): string[] {
    return this.queue.ids();
  }

  /** Shutdown: no more dispatching, no grace timer fires; sessions ending from now on leave their rows P/G. */
  stop(): void {
    this.stopped = true;
    this.grace.clear();
    this.deadlines.clearAll();
    this.generations.stop();
  }

  isStopped(): boolean {
    return this.stopped;
  }

  /**
   * A row read before a claim that went through (a resync racing a dispatch) is
   * stale: the session keeps its run, nothing is re-dispatched.
   */
  private async enqueueOne(submission: QueuedSubmission): Promise<void> {
    this.voidOlderRuns(submission);
    if (this.isHeld(submission.id)) return;
    if (this.queue.holdsSame(submission)) return;
    this.queue.remove(submission.id);
    const judge = this.stopped ? null : pickJudge(this.connected(), submission);
    if (judge) return this.dispatch(judge, submission);
    this.queue.insert(submission);
  }

  /**
   * Ends the held runs of `generation` or older: the row is queued at it, or a
   * claim moved the row past it. A run whose Final is being stored is kept,
   * because a resync can read the row that a RETRY just requeued.
   */
  private voidOlderRuns(submission: QueuedSubmission): void {
    this.grace.discard(submission.id, submission.generation);
    this.clearDeadline({
      submissionId: submission.id,
      generation: submission.generation,
    });
    this.voidReads(submission);
    for (const judge of this.sessions()) {
      const generation = judge.inFlight.get(submission.id);
      if (!generation || generation > submission.generation) continue;
      const ref = { submissionId: submission.id, generation };
      if (judge.settling.has(windingKey(ref))) continue;
      this.windDown(judge, ref);
      this.sendAbort(judge, ref);
    }
  }

  /** Runs of generation ≤ the QU row's that a handshake is still reading are void: the resume drops them. */
  private voidReads(submission: QueuedSubmission): void {
    for (const { reading } of this.resuming.values())
      for (const [key, ref] of reading)
        if (
          ref.submissionId === submission.id &&
          ref.generation <= submission.generation
        )
          reading.delete(key);
  }

  /** Some session holds a run of it, or is claiming it. */
  private isHeld(submissionId: string): boolean {
    return this.sessions().some((judge) => judge.inFlight.has(submissionId));
  }

  /**
   * CONTINUE when the row still names this judge and generation and nothing
   * voided the run during the read (`reading`), else DROP.
   */
  private async resumeOne(
    judge: DispatchTarget,
    ref: AssignmentRef,
    plan: ResumePlan,
    reading: Map<string, AssignmentRef>,
  ): Promise<void> {
    const read = await this.runs.resumableRun(ref, judge.name);
    const key = windingKey(ref);
    const stored = reading.has(key) ? read : null;
    // a resumed run keeps its read hold until the loop ends: a Hello listing it twice resumes it twice, as before
    if (stored === null || judge.isClosed) reading.delete(key);
    // taken only now: while Mongo is read the entry stays in grace, where an abort or a failed read leaves it
    if (judge.isClosed) return;
    const waiting = this.grace.take(ref, judge.name);
    if (waiting)
      this.logger.log(
        `Grace of submission ${runOf(ref)} on judge ${judge.name}: ${stored === null ? 'dropped on resume (the row moved on)' : 'resumed'}`,
      );
    if (stored === null) {
      // judge-v2 ends a dropped run with Final{ABORTED}; until then it holds a slot
      this.startWinding(judge, ref);
      this.runs.forget(ref);
      this.clearDeadline(ref);
      plan.resume.push({ ref, action: Resume_Action.ACTION_DROP, fromSeq: 0 });
      return;
    }
    judge.inFlight.set(ref.submissionId, ref.generation);
    this.resumeDeadline(judge, ref, stored.budget);
    plan.resume.push({
      ref,
      action: Resume_Action.ACTION_CONTINUE,
      fromSeq: stored.seq + 1,
    });
    if (!waiting?.abortRequested) return;
    this.abortsRequested.add(windingKey(ref));
    plan.abort.push(ref);
  }

  /**
   * A resumed run gets its kept budget again from now; after a bridge restart,
   * the one its row gives (time limit, stored Started's case count).
   */
  private resumeDeadline(
    judge: DispatchTarget,
    ref: AssignmentRef,
    stored: RunBudget | null,
  ): void {
    const onExpiry = () => this.onDeadline(judge, ref);
    if (this.deadlines.resume(windingKey(ref), onExpiry)) return;
    const budget = stored ?? UNKNOWN_RUN_BUDGET;
    this.deadlines.restore(windingKey(ref), budget, onExpiry);
  }

  /**
   * Puts the old session's runs in grace, so the newer session can resume them.
   */
  private replace(judge: DispatchTarget): void {
    const earlier = [
      this.judges.get(judge.name),
      this.resuming.get(judge.name)?.judge,
    ];
    for (const previous of new Set(earlier)) {
      if (!previous || previous === judge) continue;
      if (this.judges.get(judge.name) === previous)
        this.judges.delete(judge.name);
      this.endHandshake(previous);
      this.holdInGrace(previous);
      previous.replaced();
    }
  }

  private endHandshake(judge: DispatchTarget): void {
    if (this.resuming.get(judge.name)?.judge === judge)
      this.resuming.delete(judge.name);
  }

  /**
   * An abort for a run a handshaking session resumed: into its Welcome's abort
   * list while that is open, else straight to the judge.
   */
  private abortResumed(submissionId: string): boolean {
    for (const { judge } of this.resuming.values()) {
      const generation = judge.inFlight.get(submissionId);
      if (!generation) continue;
      const ref = { submissionId, generation };
      this.abortsRequested.add(windingKey(ref));
      this.sendAbort(judge, ref);
      return true;
    }
    return false;
  }

  /**
   * An Abort for a session still building its Welcome joins the Welcome's abort
   * list (nothing may precede the Welcome); otherwise it goes out now.
   */
  private sendAbort(judge: DispatchTarget, ref: AssignmentRef): void {
    const plan = this.resuming.get(judge.name)?.plan;
    if (this.resuming.get(judge.name)?.judge !== judge || !plan)
      return judge.abort(ref);
    const listed = plan.abort.some(
      (entry) =>
        entry.submissionId === ref.submissionId &&
        entry.generation === ref.generation,
    );
    if (!listed) plan.abort.push(ref);
  }

  /**
   * Held runs wait in grace, carrying an api abort, unless a newer session of
   * the judge already resumed them; winding runs are over for the bridge, and
   * the session that counted them is gone.
   */
  private holdInGrace(judge: DispatchTarget): void {
    const held: string[] = [];
    for (const [submissionId, generation] of judge.inFlight) {
      const ref = { submissionId, generation };
      // a run another live session holds keeps its mark: that holder owns the
      // abort (it ends with `runEnded` or `keepSlotWinding`)
      if (generation > 0 && !this.heldElsewhere(judge, submissionId)) {
        this.grace.hold(
          ref,
          judge.name,
          this.abortsRequested.delete(windingKey(ref)),
        );
        held.push(runOf(ref));
        this.deadlines.pause(windingKey(ref));
      }
    }
    if (held.length)
      this.logger.warn(
        `Judge ${judge.name} lost; submissions in grace: ${held.join(', ')}`,
      );
    judge.inFlight.clear();
    judge.winding.clear();
  }

  private heldElsewhere(except: DispatchTarget, submissionId: string): boolean {
    return this.sessions().some(
      (judge) =>
        judge !== except && !judge.isClosed && judge.inFlight.has(submissionId),
    );
  }

  /** Registered sessions and sessions in their handshake. */
  private sessions(): DispatchTarget[] {
    return unique([
      ...this.judges.values(),
      ...[...this.resuming.values()].map(({ judge }) => judge),
    ]);
  }

  /**
   * A failed write holds the run in grace again, so the retry still spends the
   * requeue. The resync's reset would not spend it.
   */
  private async graceExpired(entry: GraceEntry): Promise<void> {
    const { ref, judgeName } = entry;
    this.clearDeadline(ref);
    let outcome: GraceOutcome;
    try {
      outcome = await this.runs.graceExpired(
        ref,
        judgeName,
        entry.abortRequested,
      );
    } catch (error) {
      this.logger.error(
        `Grace expiry of submission ${runOf(ref)} on judge ${judgeName} failed, held again: ${(error as Error).message}`,
      );
      return this.holdAgain(entry);
    }
    this.logger.warn(
      `Grace of submission ${runOf(ref)} on judge ${judgeName} expired: ${GRACE_OUTCOME_TEXT[outcome]}`,
    );
    if (outcome === 'requeued') await this.dispatchRequeued(ref.submissionId);
  }

  /**
   * The row is QU: a failed read or enqueue is left to the resync. Runs from a
   * timer, so nothing may reject (an unhandled rejection kills the process).
   */
  private async dispatchRequeued(submissionId: string): Promise<void> {
    try {
      await this.enqueue(await this.submissions.loadQueued([submissionId]));
    } catch (error) {
      this.logger.error(
        `Dispatching requeued submission ${submissionId} failed, the resync recovers it: ${(error as Error).message}`,
      );
    }
  }

  private holdAgain({ ref, judgeName, abortRequested }: GraceEntry): void {
    const id = ref.submissionId;
    if (!this.stopped && !this.isHeld(id) && !this.grace.ids().includes(id))
      this.grace.hold(ref, judgeName, abortRequested);
  }

  private takesWork(judge: DispatchTarget): boolean {
    return (
      !this.stopped &&
      !judge.isClosed &&
      this.judges.get(judge.name) === judge &&
      freeSlots(judge) > 0
    );
  }

  /**
   * Reserves the slot before the claim. If the session ends during the claim,
   * the claim is given back.
   */
  private async dispatch(
    judge: DispatchTarget,
    submission: QueuedSubmission,
  ): Promise<void> {
    // never over a run some session holds: its live ref would be lost
    if (this.isHeld(submission.id)) return;
    judge.inFlight.set(submission.id, 0);
    let claimed: Claimed | null;
    try {
      claimed = await this.runs.claim(submission, judge.name);
    } catch (error) {
      judge.inFlight.delete(submission.id);
      throw error;
    }
    // another judge may have resumed an older run while this one was claimed
    if (claimed)
      this.voidOlderRuns({
        ...submission,
        generation: claimed.request.ref.generation - 1,
      });
    if (judge.isClosed || this.judges.get(judge.name) !== judge)
      return this.giveBack(judge, submission, claimed);
    if (!claimed) return void judge.inFlight.delete(submission.id);
    judge.inFlight.set(submission.id, claimed.request.ref.generation);
    this.runs.sent(claimed);
    judge.assign(claimed.request);
    this.armDeadline(judge, claimed.request.ref, claimed.request.timeLimit);
  }

  /**
   * The session ended while its claim was in flight: it never saw the run, so
   * the claim goes back without spending the requeue.
   */
  private async giveBack(
    judge: DispatchTarget,
    submission: QueuedSubmission,
    claimed: Claimed | null,
  ): Promise<void> {
    judge.inFlight.delete(submission.id);
    if (claimed && (await this.runs.release(claimed.request.ref, judge.name)))
      await this.enqueue([
        { ...submission, generation: claimed.request.ref.generation },
      ]);
  }

  /** Registered sessions that are not ending. */
  private connected(): DispatchTarget[] {
    return [...this.judges.values()].filter((judge) => !judge.isClosed);
  }
}
