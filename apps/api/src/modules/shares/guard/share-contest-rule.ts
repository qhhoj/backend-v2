import { contestPhase } from '@libs/contests';
import { ContestAccess, NO_FACTS } from '../../contests/core/contest-access';
import type { ContestAccessView } from '../../contests/core/contest-access';

/**
 * Both checks are needed. The list can open while the contest runs, and testers
 * of an upcoming contest must not leak its problems.
 */
export const isContestOpenForShares = (
  contest: ContestAccessView,
  now: Date,
): boolean =>
  contestPhase(contest, now) === 'ended' &&
  ContestAccess.canSeeFullSubmissionList(null, contest, now, NO_FACTS);
