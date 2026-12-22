import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Problem, Revision } from '@libs/database';
import type { ClientSession, Model } from 'mongoose';

@Injectable()
export class ImportedProblemRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(Revision.name) private readonly revisions: Model<Revision>,
  ) {}

  /** The new problem's id. */
  async create(
    problem: Partial<Problem>,
    session: ClientSession,
  ): Promise<string> {
    // `create` with a session takes an array.
    const [{ _id }] = await this.problems.create([problem], { session });
    return _id;
  }

  /** False when no problem matches `filter` any more. */
  async update(
    filter: Record<string, unknown>,
    fields: Record<string, unknown>,
    session: ClientSession,
  ): Promise<boolean> {
    const { matchedCount } = await this.problems
      .updateOne(
        filter,
        { $set: fields, $inc: { dataVersion: 1 } },
        { session },
      )
      .exec();
    return matchedCount === 1;
  }

  async addRevision(
    revision: Partial<Revision>,
    session: ClientSession,
  ): Promise<void> {
    await this.revisions.create([revision], { session });
  }

  /** Recompute-and-set after an import wrote the data files. */
  async setDataBytes(problemId: string, bytes: number): Promise<void> {
    await this.problems
      .updateOne({ _id: problemId }, { $set: { dataBytes: bytes } })
      .exec();
  }
}
