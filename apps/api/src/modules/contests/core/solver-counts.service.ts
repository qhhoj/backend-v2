import { Injectable } from '@nestjs/common';
import { solverCountsCacheKey } from '@libs/contests';
import { uuidStr } from '@libs/database';
import type { Contest } from '@libs/database';
import { ContestBoardCacheService } from './contest-board-cache.service';
import { ContestsRepository } from './contests.repository';
import { ParticipationsRepository } from './participations.repository';

/**
 * How long a count may lag behind the ranking when nothing purges it: at most
 * one aggregate per contest and frozen view per window.
 */
export const SOLVER_COUNTS_CACHE_SECONDS = 30;

/** Solver counts for the contest detail, read through Redis. */
@Injectable()
export class SolverCountsService {
  constructor(
    private readonly participations: ParticipationsRepository,
    private readonly contests: ContestsRepository,
    private readonly cache: ContestBoardCacheService,
  ) {}

  async countsOf(
    contest: Contest,
    isFrozenView: boolean,
  ): Promise<Map<string, number>> {
    const contestId = uuidStr(contest._id);
    const counts = await this.cache.read(
      contestId,
      solverCountsCacheKey(contestId, isFrozenView),
      async () => {
        // An edit may have purged the counts after the caller read the contest.
        const { problems } =
          (await this.contests.findById(contestId)) ?? contest;
        const byProblem = await this.participations.solverCountsOf(
          contestId,
          problems.map((entry) => ({
            problemId: uuidStr(entry.problem),
            points: entry.points,
          })),
          isFrozenView,
        );
        return {
          value: Object.fromEntries(byProblem),
          seconds: SOLVER_COUNTS_CACHE_SECONDS,
        };
      },
    );
    return new Map(Object.entries(counts));
  }
}
