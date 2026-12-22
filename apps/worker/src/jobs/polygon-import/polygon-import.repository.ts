import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { AnnouncedProblem } from '@libs/community';
import { PolygonSyncRun, Problem, User, uuidStr } from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import type { Model } from 'mongoose';
import { targetFilter } from './check/check-target';
import type { ImportFailure } from './import-failure';

const ANNOUNCED_FIELDS = {
  code: 1,
  name: 1,
  description: 1,
  timeLimit: 1,
  memoryLimit: 1,
  points: 1,
};

@Injectable()
export class PolygonImportRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(PolygonSyncRun.name)
    private readonly runs: Model<PolygonSyncRun>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  /**
   * A sync queued while another sync of the same package was pending finds that
   * one finished ok after it was queued (its history row): it has nothing to
   * do. The problem's id then, else null.
   */
  async syncedMeanwhile(
    job: PolygonImportJob,
    queuedAt: Date,
  ): Promise<string | null> {
    if (job.polygon?.purpose !== 'sync') return null;
    const problem = await this.problems
      .findOne(
        {
          ...targetFilter(job),
          deletedAt: null,
          'polygonLink.problemId': job.polygon.problemId,
          'polygonLink.packageId': job.polygon.packageId,
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    if (!problem) return null;
    const landed = await this.runs
      .exists({
        problem: problem._id,
        packageId: job.polygon.packageId,
        result: 'ok',
        createdAt: { $gt: queuedAt },
      })
      .exec();
    return landed ? uuidStr(problem._id) : null;
  }

  /** What the new-problem announcement shows, and the creator's username; null when either is gone. */
  async announcementOf(
    problemId: string,
    requesterId: string,
  ): Promise<{ problem: AnnouncedProblem; username: string } | null> {
    const [problem, requester] = await Promise.all([
      this.problems
        .findById(problemId, ANNOUNCED_FIELDS)
        .lean<AnnouncedProblem>()
        .exec(),
      this.users.findById(requesterId, { username: 1 }).lean().exec(),
    ]);
    return problem && requester
      ? { problem, username: requester.username }
      : null;
  }

  /** A failed sync is recorded on the link it was for; nothing happens when the link is gone or changed meanwhile. */
  async recordSyncFailure(
    job: PolygonImportJob,
    failure: ImportFailure,
  ): Promise<void> {
    if (job.polygon?.purpose !== 'sync') return;
    await this.problems
      .updateOne(
        {
          ...targetFilter(job),
          'polygonLink.problemId': job.polygon.problemId,
        },
        {
          $set: {
            'polygonLink.lastSyncAt': new Date(),
            'polygonLink.lastSyncResult': 'failed',
            'polygonLink.lastSyncError': failure.message,
            'polygonLink.lastSyncErrorCode': failure.code,
            'polygonLink.lastSyncErrorParams': failure.params,
            'polygonLink.lastSyncPackageId': job.polygon.packageId,
          },
        },
      )
      .exec();
  }
}
