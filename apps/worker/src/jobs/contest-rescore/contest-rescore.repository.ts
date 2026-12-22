import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { ContestRescoreScope } from '@libs/contests';
import {
  ContestParticipation,
  ContestSubmission,
  uuidStr,
} from '@libs/database';
import { ID_CHUNK } from '@libs/common';

export interface ContestSubmissionRow {
  _id: unknown;
  problem: unknown;
  points: number;
  /** The last write to the row; rows older than the field have none. */
  updatedAt?: Date;
}

/** A cursor's rows `ID_CHUNK` at a time: a contest's history is never held in memory. */
async function* inChunks<Row>(
  cursor: AsyncIterable<Row>,
): AsyncGenerator<Row[]> {
  let chunk: Row[] = [];
  for await (const row of cursor) {
    chunk.push(row);
    if (chunk.length === ID_CHUNK) {
      yield chunk;
      chunk = [];
    }
  }
  if (chunk.length) yield chunk;
}

@Injectable()
export class ContestRescoreRepository {
  constructor(
    @InjectModel(ContestSubmission.name)
    private readonly contestSubmissions: Model<ContestSubmission>,
    @InjectModel(ContestParticipation.name)
    private readonly participations: Model<ContestParticipation>,
  ) {}

  /**
   * The contest's rows, or the scope's, through a cursor (`{contest, problem}`
   * or `{participation, problem}` index).
   */
  submissionChunks(
    contestId: string,
    scope: ContestRescoreScope = {},
  ): AsyncGenerator<ContestSubmissionRow[]> {
    return inChunks(
      this.contestSubmissions
        .find(
          {
            contest: contestId,
            ...(scope.problemId ? { problem: scope.problemId } : {}),
            ...(scope.participationId
              ? { participation: scope.participationId }
              : {}),
          },
          { problem: 1, points: 1, updatedAt: 1 },
        )
        .lean<ContestSubmissionRow>()
        .cursor(),
    );
  }

  /** The contest's participation ids through a cursor (`{contest, virtual}` index). */
  participationChunks(contestId: string): AsyncGenerator<string[]> {
    return inChunks(
      this.participations
        .find({ contest: contestId }, { _id: 1 })
        .lean<{ _id: unknown }>()
        .cursor()
        .map((row) => uuidStr(row._id)),
    );
  }

  /**
   * The participations that sent the problem a submission, through a cursor
   * (`{contest, problem}` index), each id once.
   */
  async *participationsOfProblem(
    contestId: string,
    problemId: string,
  ): AsyncGenerator<string[]> {
    const seen = new Set<string>();
    const rows = this.contestSubmissions
      .find({ contest: contestId, problem: problemId }, { participation: 1 })
      .lean<{ participation: unknown }>()
      .cursor();
    for await (const chunk of inChunks(rows)) {
      const fresh = chunk
        .map((row) => uuidStr(row.participation))
        .filter((id) => !seen.has(id) && seen.add(id));
      if (fresh.length) yield fresh;
    }
  }

  /** Skips a row written since it was read: a regrade that landed meanwhile keeps its points, even
   * when they are the same as before (its graded job recomputes the participation). */
  async setPoints(
    changes: Array<{ id: string; readAt?: Date; points: number }>,
  ): Promise<number> {
    if (!changes.length) return 0;
    const { modifiedCount } = await this.contestSubmissions.bulkWrite(
      changes.map(({ id, readAt, points }) => ({
        updateOne: {
          filter: { _id: id, updatedAt: readAt ?? null },
          update: { $set: { points } },
        },
      })),
      { ordered: false },
    );
    return modifiedCount;
  }
}
