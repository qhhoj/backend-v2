import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Problem, Revision } from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import type { Model } from 'mongoose';
import { PolygonImportError } from '../polygon-import.error';
import type {
  AppliedImport,
  CommittedImport,
  ImportRun,
} from '../polygon-import.types';
import { syncedValuesOf } from '../read/local-edits';

@Injectable()
export class CommittedImportRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(Revision.name) private readonly revisions: Model<Revision>,
  ) {}

  /**
   * What an earlier delivery of this job committed; null when none did.
   * Automatic syncs reuse job ids, so an older run under the same id does not
   * count.
   */
  async find(
    run: ImportRun,
    job: PolygonImportJob,
  ): Promise<CommittedImport | null> {
    const revision = await this.revisions
      .findOne({
        userId: job.requesterId,
        entity: 'problem',
        action: 'import',
        'importRun.jobId': run.id,
        createdAt: { $gte: run.queuedAt },
      })
      .exec();
    if (!revision?.importRun) return null;
    const problem = await this.problems
      .findById(revision.entityId)
      .select('+data')
      .exec();
    if (!problem) return null;
    const { dataVersion, previousFiles, localEdits } = revision.importRun;
    return {
      applied: { problemId: problem._id, dataVersion, previousFiles },
      values: syncedValuesOf(problem.toObject()),
      localEdits,
    };
  }

  /** A later save, rename or deletion owns the data directory: the import must not write over it. */
  async assertUnchangedSince(
    { problemId, dataVersion }: AppliedImport,
    code: string,
  ): Promise<void> {
    const unchanged = await this.problems
      .exists({ _id: problemId, code, dataVersion, deletedAt: null })
      .exec();
    if (!unchanged)
      throw new PolygonImportError(
        'the problem changed before its data files were written',
        'problem_changed',
      );
  }
}
