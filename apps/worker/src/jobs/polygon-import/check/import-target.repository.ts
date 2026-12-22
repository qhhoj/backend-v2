import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Problem, Revision } from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import type { ClientSession, Model } from 'mongoose';
import { targetFilter } from './check-target';

@Injectable()
export class ImportTargetRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(Revision.name) private readonly revisions: Model<Revision>,
  ) {}

  /** The problem the job names. It finds deleted problems too, so their codes stay taken. */
  find(job: PolygonImportJob, session: ClientSession | null = null) {
    return this.problems
      .findOne(targetFilter(job))
      .select('+data')
      .session(session)
      .exec();
  }

  /**
   * Asked inside the transaction, so two first imports of one Polygon problem
   * cannot both link it (the unique index is the last guard). A problem in its
   * grace period keeps its link.
   */
  async isLinkedElsewhere(
    job: PolygonImportJob,
    session: ClientSession,
  ): Promise<boolean> {
    if (job.polygon?.purpose !== 'link') return false;
    const holder = await this.problems
      .exists({
        'polygonLink.problemId': job.polygon.problemId,
        code: { $ne: job.code },
        purgedAt: null,
      })
      .session(session)
      .exec();
    return holder !== null;
  }

  /**
   * Every field a revision after the problem's newest `import` revision changed
   * (any revision at all when it has none).
   */
  async fieldsRevisedSinceImport(problemId: string): Promise<string[]> {
    const scope = { entity: 'problem', entityId: problemId };
    const lastImport = await this.revisions
      .findOne({ ...scope, action: 'import' }, { createdAt: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec();
    const later = await this.revisions
      .find(
        {
          ...scope,
          action: { $ne: 'import' },
          ...(lastImport && { createdAt: { $gt: lastImport.createdAt } }),
        },
        { changes: 1 },
      )
      .lean()
      .exec();
    return later.flatMap(({ changes }) => Object.keys(changes ?? {}));
  }
}
