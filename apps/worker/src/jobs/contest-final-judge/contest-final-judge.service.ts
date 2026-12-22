import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS, runCoalesced } from '@libs/common';
import { contestPhase, finalSubmissionFormat } from '@libs/contests';
import { SUBMISSION_PRIORITY } from '@libs/database';
import {
  BridgeCommandsService,
  JUDGE_COMMAND_BATCH,
  submissionEvent,
  SubmissionEventsService,
} from '@libs/judging';
import type { SubmissionGradedJob } from '@libs/judging';
import { ContestFinalJudgeRepository } from './contest-final-judge.repository';

@Injectable()
export class ContestFinalJudgeService {
  private readonly logger = new Logger(ContestFinalJudgeService.name);

  constructor(
    private readonly repository: ContestFinalJudgeRepository,
    private readonly commands: BridgeCommandsService,
    private readonly events: SubmissionEventsService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Queues the pending rows that count for the score first, and older ones at
   * backlog priority. Serialised per contest, so racing triggers requeue each
   * row once.
   */
  async judgeFinal(
    contestId: string,
    { isManual, now = new Date() }: { isManual: boolean; now?: Date },
  ): Promise<number> {
    const contest = await this.repository.findContest(contestId);
    if (!contest || contest.formatName !== 'final_submission') return 0;
    const phase = contestPhase(contest, now);
    if (isManual ? phase === 'upcoming' : phase !== 'ended') return 0;
    if (
      !isManual &&
      !finalSubmissionFormat.parseConfig(contest.formatConfig).autoJudge
    )
      return 0;
    let requeued = 0;
    await runCoalesced(
      this.redis,
      `contest-final-judge:${contestId}`,
      async () => {
        for await (const rows of this.repository.newestPendingRows(
          contestId,
          JUDGE_COMMAND_BATCH,
        ))
          requeued += await this.requeue(
            rows,
            SUBMISSION_PRIORITY.batchRejudge,
          );
        for (
          let rows = await this.repository.pendingRows(
            contestId,
            JUDGE_COMMAND_BATCH,
          );
          rows.length;
          rows = await this.repository.pendingRows(
            contestId,
            JUDGE_COMMAND_BATCH,
          )
        )
          requeued += await this.requeue(rows, SUBMISSION_PRIORITY.backlog);
      },
    );
    return requeued;
  }

  /** One batch back to the queue at `priority`, commanded and announced. */
  private async requeue(
    rows: SubmissionGradedJob[],
    priority: number,
  ): Promise<number> {
    const ids = rows.map((row) => row.submissionId);
    await this.repository.requeue(ids, priority);
    await this.commands.judge(ids);
    await Promise.all(
      rows.map((row) =>
        this.events.publish(submissionEvent(row, 'queued', 'QU')),
      ),
    );
    return ids.length;
  }

  /**
   * Every minute: ended FSO contests still holding pending rows (a lost delayed
   * job, a submission stored at the last moment).
   */
  async sweep(now = new Date()): Promise<number> {
    let requeued = 0;
    for (const contestId of await this.repository.pendingContestIds())
      try {
        requeued += await this.judgeFinal(contestId, { isManual: false, now });
      } catch (error) {
        // Its rows stay pending for the next sweep and must not hold back the contests after it.
        this.logger.error(
          `Final judging of contest ${contestId} failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    return requeued;
  }
}
