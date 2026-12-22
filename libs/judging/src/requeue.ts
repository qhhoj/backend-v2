import type { UpdateQuery } from 'mongoose';
import type { Submission } from '@libs/database';

/**
 * Pending rows final judging will requeue; an editor-rejected row stays
 * rejected. The api's "pending rows exist" check uses the same filter, so it
 * never blocks on a row nothing will judge.
 */
export const JUDGEABLE_PENDING = {
  status: 'PD',
  result: { $ne: 'RJ' },
} as const;

/**
 * A rejudge is a fresh attempt: results and retry allowances are reset, and
 * `judgeGeneration` is kept. Every requeue path shares it. `keepsPin` is for
 * final judging.
 */
export const requeueUpdate = (
  priority: number,
  { keepsPin = false }: { keepsPin?: boolean } = {},
): UpdateQuery<Submission> => ({
  $set: {
    status: 'QU',
    result: null,
    time: null,
    memory: null,
    points: null,
    casePoints: 0,
    caseTotal: 0,
    error: null,
    cases: [],
    currentTestcase: 0,
    batch: false,
    isPretested: false,
    judgedOn: null,
    judgedDate: null,
    rejudgedDate: new Date(),
    priority,
    requeueCount: 0,
    retryCount: 0,
    unstoredCount: 0,
    refusedBy: [],
    deferral: null,
    effectsDueAt: null,
    ...(!keepsPin && { pinnedJudge: null }),
  },
});
