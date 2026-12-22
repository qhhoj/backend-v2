import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Problem } from '@libs/database';
import type { Model } from 'mongoose';

@Injectable()
export class PolygonLinksRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
  ) {}

  /**
   * A deleted problem that is not yet purged still holds its link, because a
   * restore brings it back.
   */
  linkedTo(polygonId: number): Promise<Problem | null> {
    return this.problems
      .findOne({ 'polygonLink.problemId': polygonId, purgedAt: null })
      .lean<Problem>()
      .exec();
  }

  /**
   * Sets `polygonLink.*` paths only while the problem is still linked to the
   * same Polygon problem; false when it is not.
   */
  async update(
    problemId: string,
    polygonId: number,
    fields: Record<string, unknown>,
  ): Promise<boolean> {
    const { matchedCount } = await this.problems
      .updateOne(
        { _id: problemId, 'polygonLink.problemId': polygonId },
        { $set: fields },
      )
      .exec();
    return matchedCount === 1;
  }

  async unlink(problemId: string, polygonId: number): Promise<boolean> {
    const { matchedCount } = await this.problems
      .updateOne(
        { _id: problemId, 'polygonLink.problemId': polygonId },
        { $set: { polygonLink: null } },
      )
      .exec();
    return matchedCount === 1;
  }
}
