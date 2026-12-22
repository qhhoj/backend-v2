import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';
import { SPECTATE } from '@libs/contests';
import {
  Contest,
  ContestAnnouncement,
  ContestBalloon,
  ContestFeedKey,
  ContestGhost,
  ContestOfficialRanking,
  ContestParticipation,
  ContestPublicRankingLink,
  ContestReplayChunk,
  ContestReplayHead,
  ContestSubmission,
  Rating,
  SimilarityPair,
  SimilarityRun,
  Submission,
  UNFINISHED_STATUSES,
  User,
} from '@libs/database';
import { JUDGEABLE_PENDING } from '@libs/judging';

/** A contest's own collections, deleted with it (legacy cascades; submissions are kept, like legacy `SET_NULL`). */
@Injectable()
export class ContestRemovalRepository {
  constructor(
    @InjectModel(Contest.name) private readonly contests: Model<Contest>,
    @InjectModel(ContestParticipation.name)
    private readonly participations: Model<ContestParticipation>,
    @InjectModel(ContestSubmission.name)
    private readonly contestSubmissions: Model<ContestSubmission>,
    @InjectModel(Submission.name)
    private readonly submissions: Model<Submission>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Rating.name) private readonly ratings: Model<Rating>,
    @InjectModel(ContestAnnouncement.name)
    private readonly announcements: Model<ContestAnnouncement>,
    @InjectModel(ContestPublicRankingLink.name)
    private readonly rankingLinks: Model<ContestPublicRankingLink>,
    @InjectModel(ContestGhost.name)
    private readonly ghosts: Model<ContestGhost>,
    @InjectModel(ContestBalloon.name)
    private readonly balloons: Model<ContestBalloon>,
    @InjectModel(ContestFeedKey.name)
    private readonly feedKeys: Model<ContestFeedKey>,
    @InjectModel(ContestReplayChunk.name)
    private readonly replayChunks: Model<ContestReplayChunk>,
    @InjectModel(ContestReplayHead.name)
    private readonly replayHeads: Model<ContestReplayHead>,
    @InjectModel(ContestOfficialRanking.name)
    private readonly officialRankings: Model<ContestOfficialRanking>,
    @InjectModel(SimilarityRun.name)
    private readonly similarityRuns: Model<SimilarityRun>,
    @InjectModel(SimilarityPair.name)
    private readonly similarityPairs: Model<SimilarityPair>,
  ) {}

  /** Through the `{contest, user}` index. */
  async hasRatings(
    contestId: string,
    session: ClientSession,
  ): Promise<boolean> {
    return (
      (await this.ratings
        .exists({ contest: contestId })
        .session(session)
        .exec()) !== null
    );
  }

  /** Live or virtual rows (spectator rows hold no results), through the `{contest, virtual}` index. */
  async hasParticipations(
    contestId: string,
    session: ClientSession,
  ): Promise<boolean> {
    return (
      (await this.participations
        .exists({ contest: contestId, virtual: { $ne: SPECTATE } })
        .session(session)
        .exec()) !== null
    );
  }

  /** Queued, judging or pending final submissions (`{status, contest, _id}` index): their results would land on a deleted contest. */
  async hasUnjudgedSubmissions(
    contestId: string,
    session: ClientSession,
  ): Promise<boolean> {
    return (
      (await this.submissions
        .exists({
          $or: [
            { status: { $in: [...UNFINISHED_STATUSES] }, contest: contestId },
            { ...JUDGEABLE_PENDING, contest: contestId },
          ],
        })
        .session(session)
        .exec()) !== null
    );
  }

  /** One conditional write: a contest made visible meanwhile is kept. */
  async deleteHidden(
    contestId: string,
    session: ClientSession,
  ): Promise<boolean> {
    const { deletedCount } = await this.contests
      .deleteOne({ _id: contestId, isVisible: false }, { session })
      .exec();
    return deletedCount === 1;
  }

  /** Current-contest pointers, then every row keyed by the contest; its submissions leave the contest. One after another: a session runs one operation at a time. */
  async deleteOwnedRows(
    contestId: string,
    session?: ClientSession,
  ): Promise<void> {
    const byContest = { contest: contestId };
    const options = { session };
    await this.clearCurrentPointers(contestId, session);
    await this.deleteSimilarityRuns(contestId, session);
    await this.participations.deleteMany(byContest, options).exec();
    await this.contestSubmissions.deleteMany(byContest, options).exec();
    await this.announcements.deleteMany(byContest, options).exec();
    await this.rankingLinks.deleteMany(byContest, options).exec();
    await this.ghosts.deleteMany(byContest, options).exec();
    await this.balloons.deleteMany(byContest, options).exec();
    await this.feedKeys.deleteMany(byContest, options).exec();
    await this.replayChunks.deleteMany(byContest, options).exec();
    await this.replayHeads.deleteOne({ _id: contestId }, options).exec();
    await this.officialRankings.deleteOne({ _id: contestId }, options).exec();
    await this.submissions
      .updateMany(byContest, { $set: { contest: null } }, options)
      .exec();
  }

  /** No index on `users.currentParticipation`: skipped when the contest has no rows. */
  private async clearCurrentPointers(
    contestId: string,
    session?: ClientSession,
  ): Promise<void> {
    const ids = await this.participations
      .distinct('_id', { contest: contestId })
      .session(session ?? null)
      .exec();
    if (!ids.length) return;
    await this.users
      .updateMany(
        { currentParticipation: { $in: ids } },
        { $set: { currentParticipation: null } },
        { session },
      )
      .exec();
  }

  private async deleteSimilarityRuns(
    contestId: string,
    session?: ClientSession,
  ): Promise<void> {
    const runIds = await this.similarityRuns
      .distinct('_id', { contest: contestId })
      .session(session ?? null)
      .exec();
    if (!runIds.length) return;
    await this.similarityPairs
      .deleteMany({ run: { $in: runIds } }, { session })
      .exec();
    await this.similarityRuns
      .deleteMany({ _id: { $in: runIds } }, { session })
      .exec();
  }
}
