import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';
import type { Submission } from '@libs/database';
import type { FilterQuery } from 'mongoose';
import { UNJUDGED_STATUSES } from '../core/submission-access';
import type { SubmissionBatchFilterDto } from './dto/submission-batch.dto';

/**
 * Where a batch reaches: one contest's submissions, one problem's, or the whole
 * site. `canEdit` is the edit right on that contest or problem.
 */
export type BatchScope =
  | { kind: 'contest'; canEdit: boolean }
  | { kind: 'problem'; canEdit: boolean }
  | { kind: 'site' };

/**
 * Ids that the named contest, problem and user resolve to. Without a problem,
 * deleted problems are skipped, so a rejudge cannot overwrite their history.
 */
export interface BatchRefs {
  contestId?: string;
  problemId?: string;
  userId?: string;
  deletedProblemIds?: string[];
}

/**
 * A site-wide batch touches problems the caller may not own, so it also needs
 * `judge.edit_all_problem`.
 */
export function mayRunBatch(principal: Principal, scope: BatchScope): boolean {
  if (!hasPermission(principal, 'judge.rejudge_submission')) return false;
  return scope.kind === 'site'
    ? hasPermission(principal, 'judge.edit_all_problem')
    : scope.canEdit;
}

const refClauses = (refs: BatchRefs): FilterQuery<Submission> => ({
  ...(refs.contestId ? { contest: refs.contestId } : {}),
  ...(refs.problemId
    ? { problem: refs.problemId }
    : refs.deletedProblemIds?.length
      ? { problem: { $nin: refs.deletedProblemIds } }
      : {}),
  ...(refs.userId ? { user: refs.userId } : {}),
});

const idClause = (dto: SubmissionBatchFilterDto): FilterQuery<Submission> => {
  const range = {
    ...(dto.ids ? { $in: dto.ids } : {}),
    ...(dto.idFrom ? { $gte: dto.idFrom } : {}),
    ...(dto.idTo ? { $lte: dto.idTo } : {}),
  };
  return Object.keys(range).length ? { _id: range } : {};
};

const dateClause = (dto: SubmissionBatchFilterDto): FilterQuery<Submission> => {
  const range = {
    ...(dto.dateFrom ? { $gte: new Date(dto.dateFrom) } : {}),
    ...(dto.dateTo ? { $lt: new Date(dto.dateTo) } : {}),
  };
  return Object.keys(range).length ? { date: range } : {};
};

const valueClauses = (
  dto: SubmissionBatchFilterDto,
): FilterQuery<Submission> => ({
  ...(dto.languages?.length ? { language: { $in: dto.languages } } : {}),
  ...(dto.results?.length ? { result: { $in: dto.results } } : {}),
  ...(dto.judgedOn ? { judgedOn: dto.judgedOn } : {}),
});

/** Every stored-field condition of the filter, before the action's own status rule. */
const matchClauses = (
  refs: BatchRefs,
  dto: SubmissionBatchFilterDto,
): FilterQuery<Submission> => ({
  ...refClauses(refs),
  ...idClause(dto),
  ...dateClause(dto),
  ...valueClauses(dto),
});

/** Submissions made from `now` on are left out, so the run resets no more than the count that allowed it. */
const beforeRun = (
  dto: SubmissionBatchFilterDto,
  now: Date,
): SubmissionBatchFilterDto => ({
  ...dto,
  dateTo:
    dto.dateTo && new Date(dto.dateTo) < now ? dto.dateTo : now.toISOString(),
});

/**
 * What a bulk rejudge resets: judged rows, and locked ones
 * (`isSubmissionLocked`) only with `force`. A rejection stays: only a single
 * rejudge undoes it.
 */
export function rejudgeFilter(
  refs: BatchRefs,
  dto: SubmissionBatchFilterDto & { force?: boolean },
  now = new Date(),
): FilterQuery<Submission> {
  return {
    ...matchClauses(refs, beforeRun(dto, now)),
    status: { $nin: [...UNJUDGED_STATUSES] },
    result: { ...(dto.results?.length ? { $in: dto.results } : {}), $ne: 'RJ' },
    ...(dto.force
      ? {}
      : { $or: [{ lockedAfter: null }, { lockedAfter: { $gte: now } }] }),
  };
}

/** What a rescore recomputes: finished rows (a queued or running one gets its points when it finishes). */
export function rescoreFilter(
  refs: BatchRefs,
  dto: SubmissionBatchFilterDto,
): FilterQuery<Submission> {
  return {
    ...matchClauses(refs, dto),
    status: { $nin: [...UNJUDGED_STATUSES] },
  };
}
