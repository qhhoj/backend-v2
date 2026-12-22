import { Inject, Injectable, Logger } from '@nestjs/common';
import { clipBytes, MINUTE_MS, sleep } from '@libs/common';
import { MAX_CASE_FEEDBACK_LENGTH } from '@libs/database';
import type { ExternalRun, SubmissionCase } from '@libs/database';
import {
  EXTERNAL_JUDGE_NAME,
  ExternalJudgeClient,
  ExternalJudgeError,
  isSubmitFailed,
  mapExternalResult,
  SUBMIT_FAILED_MESSAGE,
} from '@libs/judging';
import type { ExternalCase, ExternalOutcome, RemoteRun } from '@libs/judging';
import { SettingsService } from '@libs/settings';
import { BRIDGE_TIMINGS } from '../bridge-timings';
import type { BridgeTimings } from '../bridge-timings';
import type { QueuedSubmission } from '../dispatch/slots';
import type { Claimed } from '../submissions/runs.service';
import { RunsService } from '../submissions/runs.service';
import { SubmissionsRepository } from '../submissions/submissions.repository';
import type { RunKey } from '../submissions/write-outcome';
import { ExternalRunsRepository } from './external-runs.repository';
import type { HeldRow, SubmitTarget } from './external-runs.repository';

/** Failed polls and submits back off ×1.5 each, up to this. */
export const EXTERNAL_MAX_BACKOFF_MS = 30_000;
export const UNMAPPED_LANGUAGE_MESSAGE = (languageKey: string) =>
  `Language ${languageKey} is not supported for this problem`;
export const FILE_SUBMISSION_MESSAGE =
  'The external judge does not take file submissions';
export const TIMED_OUT_MESSAGE = (minutes: number) =>
  `No result from the external judge within ${minutes} minutes`;

/** Answers of a remote that did not take the run; after any other failure it may have it. */
const NOT_TAKEN_STATUSES = new Set([429, 500, 502, 503]);

type FinalOutcome = Exclude<ExternalOutcome, { kind: 'processing' }>;

const keyOf = (row: HeldRow, seq: number): RunKey => ({
  ref: { submissionId: row.id, generation: row.generation },
  judgeName: EXTERNAL_JUDGE_NAME,
  seq,
});

const caseRowOf = (testCase: ExternalCase): SubmissionCase => ({
  position: 1,
  status: testCase.status,
  time: testCase.time,
  memory: testCase.memory,
  points: testCase.points,
  total: testCase.total,
  batch: null,
  feedback: clipBytes(testCase.feedback, MAX_CASE_FEEDBACK_LENGTH),
  extendedFeedback: '',
  output: '',
});

/**
 * The external judge as a pseudo-judge (`@external`): claims queued submissions of external problems, submits them to the PCD VJudge,
 * polls the remote run and writes the result through the same seq-checked writes a judge's messages cause (seq 1 accepted, 2 grading,
 * 3 the one case, then Final). Mongo is the truth: every tick re-reads the rows it holds, so a restart resumes polling.
 */
@Injectable()
export class ExternalRunnerService {
  private readonly logger = new Logger(ExternalRunnerService.name);
  private timer?: NodeJS.Timeout;
  private ticking: Promise<void> | null = null;
  private tickAgain = false;
  private stopped = true;
  private lastSubmitAt = 0;
  /** Submits fail since `since`: no new claim before `retryAt`. */
  private outage: { since: number; failures: number; retryAt: number } | null =
    null;

  constructor(
    @Inject(BRIDGE_TIMINGS) private readonly timings: BridgeTimings,
    private readonly client: ExternalJudgeClient,
    private readonly settings: SettingsService,
    private readonly repository: ExternalRunsRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly runs: RunsService,
  ) {}

  start(): void {
    this.stopped = false;
    this.timer = setInterval(() => this.wake(), this.timings.externalTickMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.ticking;
  }

  /** A tick now, or right after the running one (a command named new work). */
  wake(): void {
    if (this.stopped) return;
    if (this.ticking) {
      this.tickAgain = true;
      return;
    }
    this.ticking = this.tickWhileWoken().finally(() => {
      this.ticking = null;
    });
  }

  /** The api aborted a submission: a run the adapter holds ends as AB; the remote run is left to finish and its answer ignored. */
  async abort(submissionId: string): Promise<void> {
    const row = await this.repository.heldRow(submissionId);
    if (row)
      await this.runs.graceExpired(
        keyOf(row, 0).ref,
        EXTERNAL_JUDGE_NAME,
        true,
      );
  }

  private async tickWhileWoken(): Promise<void> {
    do {
      this.tickAgain = false;
      await this.tick().catch((error: Error) =>
        this.logger.error(`External judge tick failed: ${error.message}`),
      );
    } while (this.tickAgain && !this.stopped);
  }

  /** Held runs first (they free capacity), then new claims up to `externalJudge.maxInFlight`, none while submits back off. Unconfigured: nothing moves; queued rows wait. */
  private async tick(): Promise<void> {
    if (!this.client.isConfigured()) return;
    const held = await this.repository.heldRows();
    for (const row of held) {
      if (this.stopped) return;
      await this.advance(row);
    }
    if (this.isPaused()) return;
    const capacity =
      this.settings.get('externalJudge.maxInFlight') - held.length;
    const ids = await this.repository.queuedIds(capacity);
    const queued = ids.length
      ? await this.submissions.loadQueued(ids, { external: true })
      : [];
    for (const submission of queued) {
      if (this.stopped || this.isPaused()) return;
      await this.waitForSubmitGap();
      await this.claimAndSubmit(submission);
    }
  }

  /** One held run: lost (no remote id for this generation), not due yet, still judging, or finished; past maxWaitMinutes it is polled once more and ends as IE unless that answer is final. */
  private async advance(row: HeldRow): Promise<void> {
    const run = await this.repository.runOf(row.id);
    if (!run || run.generation !== row.generation || !run.remoteId)
      return this.lost(row);
    const timedOut = this.isTimedOut(run);
    if (!timedOut && !this.isDue(run)) return;
    const outcome = await this.poll(row, run.remoteId);
    if (outcome && outcome.kind !== 'processing')
      return this.finish(row, outcome);
    if (timedOut)
      await this.finish(row, {
        kind: 'internal-error',
        message: TIMED_OUT_MESSAGE(
          this.settings.get('externalJudge.maxWaitMinutes'),
        ),
      });
  }

  /** The bridge stopped between claim and submit, or the submit got no clear answer: the remote may or may not have the run. Requeued once (the judge-loss rule), internal error the second time, so it is submitted at most twice and never lost. */
  private async lost(row: HeldRow): Promise<void> {
    const outcome = await this.runs.graceExpired(
      keyOf(row, 0).ref,
      EXTERNAL_JUDGE_NAME,
      false,
    );
    this.logger.warn(
      `External run of submission ${row.id} gen ${row.generation} has no remote id: ${outcome}`,
    );
  }

  private isOverMaxWait(since: number): boolean {
    const maxWaitMs =
      this.settings.get('externalJudge.maxWaitMinutes') * MINUTE_MS;
    return Date.now() - since > maxWaitMs;
  }

  private isTimedOut(run: ExternalRun): boolean {
    return !!run.submittedAt && this.isOverMaxWait(run.submittedAt.getTime());
  }

  private isDue(run: ExternalRun): boolean {
    const since = run.lastPolledAt ?? run.submittedAt;
    if (!since) return true;
    return Date.now() - since.getTime() >= this.backoffMs(run.pollErrors);
  }

  private backoffMs(failures: number): number {
    return Math.min(
      this.timings.externalPollMs * 1.5 ** Math.min(failures, 5),
      EXTERNAL_MAX_BACKOFF_MS,
    );
  }

  private isPaused(): boolean {
    return this.outage !== null && Date.now() < this.outage.retryAt;
  }

  private pauseClaims(): void {
    const { since, failures } = this.outage ?? {
      since: Date.now(),
      failures: 0,
    };
    this.outage = {
      since,
      failures: failures + 1,
      retryAt: Date.now() + this.backoffMs(failures + 1),
    };
  }

  /** What the remote says now, or null after a transient failure (backs off); any other failure is an internal error. */
  private async poll(
    row: HeldRow,
    remoteId: string,
  ): Promise<ExternalOutcome | null> {
    let answer: RemoteRun;
    try {
      answer = await this.client.status(remoteId);
    } catch (error) {
      if (error instanceof ExternalJudgeError && !error.isTransient)
        return { kind: 'internal-error', message: error.message };
      this.logger.warn(
        `Polling the external run of submission ${row.id} failed: ${(error as Error).message}`,
      );
      await this.repository.pollFailed(row.id, row.generation);
      return null;
    }
    await this.repository.answered(row.id, row.generation, answer);
    return mapExternalResult(answer, {
      partial: await this.repository.isPartial(row.id),
    });
  }

  private async waitForSubmitGap(): Promise<void> {
    const wait =
      this.lastSubmitAt + this.timings.externalSubmitGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastSubmitAt = Date.now();
  }

  /** Claim (QU → P, new generation), then submit; the run is accepted and grading once the remote id is stored. */
  private async claimAndSubmit(submission: QueuedSubmission): Promise<void> {
    const claimed = await this.runs.claim(submission, EXTERNAL_JUDGE_NAME);
    if (!claimed) return;
    this.runs.sent(claimed);
    const row: HeldRow = {
      id: submission.id,
      generation: claimed.request.ref.generation,
      judgeSeq: 0,
    };
    const target = await this.repository.submitTarget(row.id);
    // the link was switched off meanwhile: back to the queue, where a judge takes it
    if (!target)
      return void (await this.runs.release(
        keyOf(row, 0).ref,
        EXTERNAL_JUDGE_NAME,
      ));
    const refusal = this.refusalOf(claimed, target, submission.languageKey);
    if (refusal)
      return this.finish(row, { kind: 'compile-error', log: refusal });
    await this.submit(
      row,
      { ...target, remoteLanguage: target.remoteLanguage! },
      claimed.request.source,
    );
  }

  private refusalOf(
    claimed: Claimed,
    target: SubmitTarget,
    languageKey: string,
  ): string | null {
    if (claimed.request.fileOnly) return FILE_SUBMISSION_MESSAGE;
    return target.remoteLanguage
      ? null
      : UNMAPPED_LANGUAGE_MESSAGE(languageKey);
  }

  private async submit(
    row: HeldRow,
    target: SubmitTarget & { remoteLanguage: string },
    source: string,
  ): Promise<void> {
    await this.repository.start(row.id, row.generation, target);
    let answer: RemoteRun;
    try {
      answer = await this.client.submit({
        oj: target.oj,
        problemId: target.problemId,
        language: target.remoteLanguage,
        source,
      });
    } catch (error) {
      return this.submitFailed(row, error);
    }
    this.outage = null;
    if (isSubmitFailed(answer) || !answer.remoteId)
      return this.finish(row, {
        kind: 'internal-error',
        message: answer.errorMessage ?? SUBMIT_FAILED_MESSAGE,
      });
    await this.repository.submitted(row.id, row.generation, answer);
    if ((await this.runs.accepted(keyOf(row, 1))) === 'applied')
      await this.runs.started(keyOf(row, 2), false);
  }

  /** An outage keeps the submission queued, up to maxWaitMinutes; any other failure is an internal error. */
  private async submitFailed(row: HeldRow, error: unknown): Promise<void> {
    if (!(error instanceof ExternalJudgeError))
      return this.finish(row, {
        kind: 'internal-error',
        message: SUBMIT_FAILED_MESSAGE,
      });
    if (error.isTransient) this.pauseClaims();
    else this.outage = null;
    if (!this.outage || this.isOverMaxWait(this.outage.since))
      return this.finish(row, {
        kind: 'internal-error',
        message: error.message,
      });
    this.logger.warn(
      `Submitting ${row.id} to the external judge failed, new submits wait: ${error.message} (HTTP ${error.status ?? 'none'})`,
    );
    if (!error.isUnsent && !NOT_TAKEN_STATUSES.has(error.status ?? 0))
      return this.lost(row);
    await this.runs.release(keyOf(row, 0).ref, EXTERNAL_JUDGE_NAME);
  }

  /** The run's last writes from wherever it stands (a restart may leave it at any seq); a write that is not applied (rejudged, aborted) ends it. */
  private async finish(row: HeldRow, outcome: FinalOutcome): Promise<void> {
    if (outcome.kind === 'compile-error')
      return void (await this.runs.final(keyOf(row, row.judgeSeq + 1), {
        kind: 'compile-error',
        log: outcome.log,
        dataVersionUsed: 0,
      }));
    if (outcome.kind === 'internal-error')
      return void (await this.runs.final(keyOf(row, row.judgeSeq + 1), {
        kind: 'internal-error',
        log: outcome.message,
        dataVersionUsed: 0,
      }));
    const seq = await this.writeCase(row, outcome.testCase);
    if (seq !== null)
      await this.runs.final(keyOf(row, seq + 1), {
        kind: 'graded',
        log: '',
        dataVersionUsed: 0,
      });
  }

  /** Accepted, grading and the case, each only if not written yet; the seq reached, or null when a write was refused. */
  private async writeCase(
    row: HeldRow,
    testCase: ExternalCase,
  ): Promise<number | null> {
    const steps: [number, (key: RunKey) => Promise<string>][] = [
      [1, (key) => this.runs.accepted(key)],
      [2, (key) => this.runs.started(key, false)],
      [3, (key) => this.runs.cases(key, [caseRowOf(testCase)])],
    ];
    for (const [seq, write] of steps) {
      if (row.judgeSeq >= seq) continue;
      if ((await write(keyOf(row, seq))) !== 'applied') return null;
    }
    return Math.max(row.judgeSeq, 3);
  }
}
