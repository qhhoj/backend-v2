import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  Language,
  PROBLEM_LIMITS,
  ProblemGroup,
  ProblemType,
} from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import type { ClientSession, Model } from 'mongoose';
import { PolygonImportError } from '../polygon-import.error';
import { nonEmpty } from './problem-fields';

@Injectable()
export class NewProblemCatalogRepository {
  constructor(
    @InjectModel(ProblemGroup.name)
    private readonly groups: Model<ProblemGroup>,
    @InjectModel(ProblemType.name)
    private readonly types: Model<ProblemType>,
    @InjectModel(Language.name) private readonly languages: Model<Language>,
  ) {}

  /**
   * Defaults for a new problem: the oldest group and type (UUIDv7 ids sort by
   * time), all problem languages and the lowest point value.
   */
  async find(job: PolygonImportJob, session: ClientSession) {
    return {
      groupId:
        job.groupId ?? (await this.oldest(this.groups, 'group', session)),
      typeIds: nonEmpty(job.typeIds) ?? [
        await this.oldest(this.types, 'type', session),
      ],
      allowedLanguages: (
        await this.languages
          .find({ includeInProblem: true }, { _id: 1 })
          .session(session)
          .exec()
      ).map((language) => language._id),
      points: job.points ?? PROBLEM_LIMITS.points.min,
      authors: job.authors ?? [],
      curators: job.curators ?? [],
    };
  }

  private async oldest(
    model: Model<ProblemGroup | ProblemType>,
    what: string,
    session: ClientSession,
  ): Promise<string> {
    const row = await model.findOne().sort({ _id: 1 }).session(session).exec();
    if (!row)
      throw new PolygonImportError(
        `no problem ${what} exists`,
        'catalog_missing',
        { what },
      );
    return row._id;
  }
}
