import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { BRIDGE_TIMINGS } from './bridge-timings';
import type { BridgeTimings } from './bridge-timings';
import { CommandsService } from './dispatch/commands.service';
import { ExternalRunnerService } from './external/external-runner.service';
import { DispatcherService } from './dispatch/dispatcher.service';
import { JudgesRepository } from './judges/judges.repository';
import { JudgeLinkServer } from './link/judge-link.server';
import { RunsService } from './submissions/runs.service';
import { SubmissionsRepository } from './submissions/submissions.repository';

/**
 * Start and stop order of the bridge, in one place. Mongo is the queue's truth:
 * a start rebuilds the in-memory queue from it and a resync keeps reading it.
 */
@Injectable()
export class BridgeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BridgeService.name);
  private resyncTimer?: NodeJS.Timeout;
  private resyncing = false;
  private unheldBefore = new Set<string>();

  constructor(
    @Inject(BRIDGE_TIMINGS) private readonly timings: BridgeTimings,
    private readonly dispatch: DispatcherService,
    private readonly commands: CommandsService,
    private readonly server: JudgeLinkServer,
    private readonly judges: JudgesRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly runs: RunsService,
    private readonly external: ExternalRunnerService,
  ) {}

  /**
   * The order matters. The port is bound first, so a second process fails
   * before it touches Mongo. The stream position is read before the queue is
   * rebuilt, so no command is missed.
   */
  async onApplicationBootstrap(): Promise<void> {
    const port = await this.server.listen();
    await this.judges.setAllOffline();
    const position = await this.commands.position();
    await this.dispatch.enqueue(await this.submissions.loadQueued());
    await this.dispatch.enqueueGenerations();
    this.commands.start(position);
    this.external.start();
    this.resyncTimer = setInterval(
      () => void this.resync(),
      this.timings.resyncMs,
    );
    this.server.acceptJudges();
    this.logger.log(`Judges connect on port ${port}`);
  }

  /**
   * Dispatching stops first, so sessions ended by the shutdown leave their rows
   * P/G (no grace, no requeue spent) for a resume or the next start; judges are
   * marked offline once their sessions are gone.
   */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.resyncTimer);
    await this.external.stop();
    this.dispatch.stop();
    await this.commands.stop();
    await this.server.close();
    await this.judges.setAllOffline();
  }

  /**
   * Recovers from lost commands and lost writes, because Mongo is the truth. A
   * tick is skipped while the last one runs.
   */
  private async resync(): Promise<void> {
    if (this.resyncing) return;
    this.resyncing = true;
    const steps: Array<[name: string, run: () => Promise<void>]> = [
      ['judge access', () => this.reconcileJudges()],
      ['stranded runs', () => this.requeueStranded()],
      ['absent pins', () => this.unpinAbsent()],
      ['queue', () => this.dispatch.resyncQueue()],
      ['generations', () => this.dispatch.resyncGenerations()],
    ];
    for (const [name, run] of steps)
      try {
        await run();
      } catch (error) {
        this.logger.error(
          `Resync step "${name}" failed: ${(error as Error).message}`,
        );
      }
    this.resyncing = false;
  }

  /**
   * Queued rows pinned to a judge that stayed away past `pinFallbackMs` go to
   * any judge; the queue step after this one applies it.
   */
  private async unpinAbsent(): Promise<void> {
    const ids = await this.submissions.unpinAbsent(
      this.dispatch.connectedNames(),
      new Date(Date.now() - this.timings.pinFallbackMs),
    );
    if (!ids.length) return;
    this.logger.warn(
      `Resync released ${ids.length} submissions pinned to an absent judge`,
    );
  }

  /**
   * A block, disable or key rotation whose command was lost still takes effect:
   * the sessions registered when the rows are read are compared with them; one
   * that registers meanwhile waits for the next tick.
   */
  private async reconcileJudges(): Promise<void> {
    const sessions = this.dispatch.registeredSessions();
    if (!sessions.length) return;
    const access = await this.judges.accessOf(sessions.map(({ name }) => name));
    for (const name of await this.dispatch.reconcile(sessions, access))
      this.server.revoke(name);
  }

  /**
   * A run can be unheld for a moment while its row is still P or G, so it is
   * requeued only after two ticks in a row. No requeue is spent, because the
   * judge did not fail.
   */
  private async requeueStranded(): Promise<void> {
    const inFlight = await this.submissions.inFlightRuns();
    const held = new Set(this.dispatch.heldIds());
    const unheld = inFlight.filter((run) => !held.has(run.id));
    const stranded = unheld.filter((run) => this.unheldBefore.has(run.id));
    this.unheldBefore = new Set(unheld.map((run) => run.id));
    if (!stranded.length) return;
    const requeued = await this.submissions.resetStrandedRuns(stranded);
    this.runs.announceRequeued(requeued);
    this.logger.warn(
      `Resync requeued ${requeued.length} submissions no judge held`,
    );
  }
}
