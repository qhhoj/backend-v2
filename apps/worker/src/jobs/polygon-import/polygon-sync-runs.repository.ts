import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { PolygonSyncRun, Problem, uuidStr } from '@libs/database';
import type { PolygonSyncStep } from '@libs/database';
import type { PolygonImportJob, PolygonSource } from '@libs/problems';
import type { Model } from 'mongoose';
import { targetFilter } from './check/check-target';
import type { ImportFailure } from './import-failure';

/** How a job ended: the problem it wrote, or where and why it stopped (the error as shown to the requester). */
export type RunOutcome =
  | { result: 'ok'; problemId: string }
  | { result: 'failed'; step: PolygonSyncStep; failure: ImportFailure };

type RunFields = Omit<PolygonSyncRun, '_id' | 'createdAt'>;

/** The history row of one finished Polygon job; `problem` is the QHHOJ problem id, null when none exists. */
function syncRunOf(
  jobId: string,
  job: PolygonImportJob & { polygon: PolygonSource },
  outcome: RunOutcome,
  problem: string | null,
): RunFields {
  const source = job.polygon;
  const failed = outcome.result === 'failed';
  return {
    problem,
    code: job.code,
    polygonProblemId: source.problemId,
    polygonName: source.name,
    revision: source.revision,
    packageId: source.packageId,
    packageCreatedAt: source.packageCreatedAt
      ? new Date(source.packageCreatedAt)
      : null,
    packageType: source.packageType ?? 'full',
    purpose: source.purpose,
    trigger: source.trigger ?? 'manual',
    requestedBy: job.requesterId,
    jobId,
    result: outcome.result,
    failedStep: failed ? outcome.step : null,
    error: failed ? outcome.failure.message : null,
    errorCode: failed ? outcome.failure.code : null,
    errorParams: failed ? outcome.failure.params : null,
  };
}

/** The Polygon sync history, and the last sync on the problem's link. Zip imports (no `polygon` source) are not recorded. */
@Injectable()
export class PolygonSyncRunsRepository {
  constructor(
    @InjectModel(PolygonSyncRun.name)
    private readonly runs: Model<PolygonSyncRun>,
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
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

  async record(
    jobId: string,
    job: PolygonImportJob,
    outcome: RunOutcome,
  ): Promise<void> {
    if (!job.polygon) return;
    const problem =
      outcome.result === 'ok' ? outcome.problemId : (job.problemId ?? null);
    await this.runs.create(
      syncRunOf(jobId, { ...job, polygon: job.polygon }, outcome, problem),
    );
  }

  /** A failed sync is recorded on the link it was for; nothing happens when the link is gone or changed meanwhile. */
  async recordFailureOnLink(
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
