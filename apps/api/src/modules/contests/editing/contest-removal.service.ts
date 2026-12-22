import { rm } from 'node:fs/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type Redis from 'ioredis';
import type { ClientSession, Connection } from 'mongoose';
import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';
import { AppError, ENV, InjectJob, REDIS } from '@libs/common';
import type { ApiConfig, JobProducer } from '@libs/common';
import {
  contestJobs,
  contestDataPath,
  contestExportPath,
  finalJudgeJobId,
  publishJobId,
  purgeRankingCache,
} from '@libs/contests';
import type { ContestFinalJudgeJob, ContestPublishJob } from '@libs/contests';
import { RevisionsRepository } from '../../shared/revisions.repository';
import type { ContestDocument } from '../core/contests.repository';
import { ContestsService } from '../core/contests.service';
import { ContestRemovalRepository } from './contest-removal.repository';

const notDeletable = (message: string) =>
  new AppError('contest_not_deletable', 409, message);

/** Legacy admin single delete (bulk delete stays blocked), for a mistaken, test or cloned contest. */
@Injectable()
export class ContestRemovalService {
  private readonly logger = new Logger(ContestRemovalService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly contestsService: ContestsService,
    private readonly removal: ContestRemovalRepository,
    private readonly revisions: RevisionsRepository,
    @InjectJob(contestJobs.finalJudge)
    private readonly finalJudges: JobProducer<ContestFinalJudgeJob>,
    @InjectJob(contestJobs.publish)
    private readonly publishes: JobProducer<ContestPublishJob>,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: ApiConfig,
  ) {}

  /** Editors only, with the key typed again (`confirm`); a visible, rated or still-judging contest, and one with live or virtual participations unless the caller has `judge.edit_all_contest`, is refused with 409 `contest_not_deletable`. */
  async remove(
    principal: Principal,
    key: string,
    confirm: string,
  ): Promise<void> {
    const contest = await this.contestsService.editableContest(principal, key);
    if (confirm !== contest.key)
      throw new AppError(
        'confirmation_mismatch',
        400,
        'Type the contest key to confirm',
      );
    // One transaction: a delete that fails midway keeps the contest whole, so it can be repeated.
    await this.connection.transaction(async (session) => {
      await this.assertDeletable(principal, contest, session);
      if (!(await this.removal.deleteHidden(contest._id, session)))
        throw notDeletable(
          'The contest was made visible meanwhile and was kept',
        );
      await this.revisions.append(
        {
          entity: 'contest',
          entityId: contest._id,
          action: 'delete',
          userId: principal.userId,
          changes: {},
          comment: `${contest.key}: ${contest.name}`,
        },
        session,
      );
      await this.removal.deleteOwnedRows(contest._id, session);
    });
    await this.clearLeftovers(contest);
  }

  /** Hidden only (others may depend on a visible one), never rated (later ratings were computed from it), with nothing left to judge, and without participations unless the caller edits every contest (a contest's results are deleted by staff only). */
  private async assertDeletable(
    principal: Principal,
    contest: ContestDocument,
    session: ClientSession,
  ): Promise<void> {
    if (contest.isVisible)
      throw notDeletable('Hide the contest before deleting it');
    if (await this.removal.hasRatings(contest._id, session))
      throw notDeletable('A rated contest cannot be deleted');
    if (await this.removal.hasUnjudgedSubmissions(contest._id, session))
      throw notDeletable('Wait until its submissions are judged');
    if (
      !hasPermission(principal, 'judge.edit_all_contest') &&
      (await this.removal.hasParticipations(contest._id, session))
    )
      throw notDeletable(
        'A contest with participations needs judge.edit_all_contest to delete',
      );
  }

  /** The scheduled end jobs (best effort), the cached board and the export and data zips (they hold every contestant's source); a failure is logged, the contest is already gone. */
  private async clearLeftovers(contest: ContestDocument): Promise<void> {
    const log = (what: string) => (error: Error) =>
      this.logger.error(`${what} of ${contest.key}: ${error.message}`);
    await this.finalJudges.withdraw(
      finalJudgeJobId(contest._id, contest.endTime),
    );
    await this.publishes.withdraw(publishJobId(contest._id, contest.endTime));
    await purgeRankingCache(this.redis, contest._id).catch(
      log('Ranking cache not purged'),
    );
    const root = this.env.contestDataRoot;
    if (root)
      for (const path of [
        contestExportPath(root, contest._id),
        contestDataPath(root, contest._id),
      ])
        await rm(path, { force: true }).catch(log('Contest zip not removed'));
  }
}
