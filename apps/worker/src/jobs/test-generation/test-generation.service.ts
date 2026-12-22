import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestGenerationFailure } from '@libs/database';
import { BridgeCommandsService, featureOf } from '@libs/judging';
import type { GenerationPlan } from '@libs/judging';
import { MINUTE_MS, SECOND_MS } from '@libs/common';
import { TestGenerationRepository } from './test-generation.repository';

const POLL_MS = SECOND_MS;
/** A row nobody takes for this long, with no capable judge online, will not run. */
const NO_JUDGE_AFTER_MS = 2 * MINUTE_MS;
/**
 * Seconds waited past the plan's deadline. Longer than the bridge's own grace,
 * so the bridge fails a late generation first.
 */
const WAIT_GRACE_S = 120;

/** How long a generation is waited for, from when it was queued. */
export const waitLimitS = (plan: GenerationPlan): number =>
  plan.deadlineS + WAIT_GRACE_S;

/**
 * How a generation ended: done (result uploaded), failed on the judge, removed,
 * past its deadline, or never taken because no capable judge is online.
 */
export type GenerationEnd =
  | { kind: 'done' }
  | { kind: 'failed'; failure: TestGenerationFailure }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }
  | { kind: 'no-judge' };

/** Runs a plan on a judge: builds the tests of a problem, or only compiles its programs. */
@Injectable()
export class TestGenerationService {
  constructor(
    private readonly repository: TestGenerationRepository,
    private readonly commands: BridgeCommandsService,
  ) {}

  /**
   * The `generate` command wakes the bridge, and its resync picks up a lost
   * command. The result zip of a run that is done goes to `destination`, because
   * the row and its files are always removed.
   */
  async run(
    plan: GenerationPlan,
    bundle: Readable,
    destination?: string,
  ): Promise<GenerationEnd> {
    const id = await this.repository.enqueue(plan, bundle);
    try {
      await this.commands.generate(id);
      const end = await this.waitForEnd(id, plan);
      if (end.kind === 'done' && destination)
        await this.repository.saveResult(id, destination);
      return end;
    } finally {
      await this.repository.remove(id);
    }
  }

  /** Whether a judge that can run the plan is online now. */
  hasCapableJudge(plan: GenerationPlan): Promise<boolean> {
    return this.repository.hasCapableJudge(featureOf(plan));
  }

  private async waitForEnd(
    id: string,
    plan: GenerationPlan,
  ): Promise<GenerationEnd> {
    const startedAt = Date.now();
    const capMs = waitLimitS(plan) * SECOND_MS;
    for (;;) {
      const state = await this.repository.stateOf(id);
      if (!state) return { kind: 'cancelled' };
      if (state.status === 'done') return { kind: 'done' };
      if (state.status === 'failed')
        return { kind: 'failed', failure: state.failure! };
      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs > capMs) return { kind: 'timeout' };
      if (state.status === 'queued' && (await this.stranded(plan, elapsedMs)))
        return { kind: 'no-judge' };
      await sleep(POLL_MS);
    }
  }

  private async stranded(
    plan: GenerationPlan,
    queuedMs: number,
  ): Promise<boolean> {
    return queuedMs > NO_JUDGE_AFTER_MS && !(await this.hasCapableJudge(plan));
  }
}
