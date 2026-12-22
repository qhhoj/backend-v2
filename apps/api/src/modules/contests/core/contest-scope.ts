import { contestPhase } from '@libs/contests';
import { uuidStr } from '@libs/database';
import type { Contest } from '@libs/database';
import type { ContestScope } from '../../problems/core/problem-access';

/**
 * Once a contest has started, all its problems are visible to someone inside
 * it, even private ones.
 */
export function contestScopeOf(contest: Contest, now: Date): ContestScope {
  return {
    contestId: uuidStr(contest._id),
    started: contestPhase(contest, now) !== 'upcoming',
    problemIds: contest.problems.map((entry) => uuidStr(entry.problem)),
  };
}
