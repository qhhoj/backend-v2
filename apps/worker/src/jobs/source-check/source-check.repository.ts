import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Problem } from '@libs/database';
import type { SourceCheckJob } from '@libs/problems';
import type { Model } from 'mongoose';
import { headersOf } from './source-check-plan';
import type { CheckResult, StoredHeaders } from './source-check-plan';

/** Null also matches a row without a version, which is what a job without one was queued for. */
const ownCheck = ({ kind, file, dataVersion }: SourceCheckJob) => ({
  [`sourceChecks.${kind}.file`]: file,
  [`sourceChecks.${kind}.dataVersion`]: dataVersion ?? null,
});

/** Where a checked source lives and the headers stored beside it. */
export interface CheckedSource {
  code: string;
  headers: string[];
}

@Injectable()
export class SourceCheckRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
  ) {}

  /** The problem's code and the headers its sources compile with; null when the file was replaced or removed since. */
  async sourceIfCurrent(job: SourceCheckJob): Promise<CheckedSource | null> {
    const row = await this.problems
      .findOne(
        {
          _id: job.problemId,
          deletedAt: null,
          [`data.${job.kind}`]: job.file,
          ...ownCheck(job),
        },
        { code: 1, 'data.customHeader': 1, 'data.helperHeaders': 1 },
      )
      .lean<{ code: string; data?: StoredHeaders }>()
      .exec();
    return row
      ? { code: row.code, headers: headersOf(job.kind, row.data) }
      : null;
  }

  /** Writes the result unless the check now belongs to another upload. */
  async record(job: SourceCheckJob, result: CheckResult): Promise<void> {
    const at = `sourceChecks.${job.kind}`;
    await this.problems
      .updateOne(
        { _id: job.problemId, ...ownCheck(job) },
        {
          $set: {
            [`${at}.status`]: result.status,
            [`${at}.log`]: result.log,
            [`${at}.checkedAt`]: result.checkedAt,
          },
        },
      )
      .exec();
  }
}
