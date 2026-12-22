import { IN_FLIGHT_STATUSES } from '@libs/database';
import type { SubmissionStatus } from '@libs/database';
import type { AssignmentRef } from '@libs/judge-proto';
import { MAX_SUBMISSION_CASES } from '../link/link-limits';

/** One judge message's write: the run it belongs to, who sent it, and its seq. */
export interface RunKey {
  ref: AssignmentRef;
  judgeName: string;
  seq: number;
}

/**
 * `duplicate` is acked again and `stale` makes the session abort the run.
 * `gap`, `full` and `order` are protocol errors.
 */
export type WriteOutcome =
  'applied' | 'duplicate' | 'stale' | 'gap' | 'full' | 'order';

/** The fields of a row that decide why a write missed; `cases` is counted, never loaded. */
export interface StoredRun {
  judgedOn: string | null;
  judgeGeneration: number;
  judgeSeq: number;
  status: SubmissionStatus;
  caseCount: number;
  /** RETRYs answered since the last rejudge (a missing field counts as 0). */
  retryCount: number;
  /** Judge builds that refused it as unsupported since the last rejudge (`refusedBy`, counted). */
  refusalCount: number;
  /** Transient RETRYs since the last rejudge (`deferral.count`; none: 0). */
  deferralCount: number;
}

export interface WriteExpectation {
  /** Statuses the write filtered on. */
  statuses: readonly SubmissionStatus[];
  /** Cases the write would append (CaseResults), else 0. */
  addsCases: number;
}

/**
 * A RETRY requeue keeps the generation and seq, so a seq up to it is a replay.
 * Every other requeue resets one of the fields checked here.
 */
const isRetriedRun = (key: RunKey, stored: StoredRun): boolean =>
  stored.judgedOn === null &&
  stored.status === 'QU' &&
  stored.retryCount + stored.refusalCount + stored.deferralCount > 0 &&
  stored.judgeGeneration === key.ref.generation &&
  key.seq <= stored.judgeSeq;

/**
 * Why a write filtered on
 * `{judgedOn, judgeGeneration, judgeSeq: seq - 1, status}` matched nothing,
 * from one read of the row (null: the row is gone).
 */
export function classifyMiss(
  key: RunKey,
  stored: StoredRun | null,
  expected: WriteExpectation,
): Exclude<WriteOutcome, 'applied'> {
  if (stored && isRetriedRun(key, stored)) return 'duplicate';
  if (
    !stored ||
    stored.judgedOn !== key.judgeName ||
    stored.judgeGeneration !== key.ref.generation
  )
    return 'stale';
  if (key.seq <= stored.judgeSeq) return 'duplicate';
  if (key.seq > stored.judgeSeq + 1) return 'gap';
  if (!expected.statuses.includes(stored.status))
    return IN_FLIGHT_STATUSES.includes(stored.status) ? 'order' : 'stale';
  if (stored.caseCount + expected.addsCases > MAX_SUBMISSION_CASES)
    return 'full';
  // the row changed between the write and this read: the next message decides
  return 'stale';
}

/**
 * No verdict is stored. The session treats it as a Final that could not be
 * stored and does not retry.
 */
export class IncompleteRunError extends Error {
  override readonly name = 'IncompleteRunError';
}

/** Why `positions` are not exactly 1..`caseCount` once each, or null when they are. */
export function caseCountMismatch(
  positions: readonly number[],
  caseCount: number,
): string | null {
  const sorted = [...positions].sort((left, right) => left - right);
  if (
    sorted.length === caseCount &&
    sorted.every((position, index) => position === index + 1)
  )
    return null;
  return `${positions.length} cases stored at positions [${sorted.slice(0, 20).join(', ')}${sorted.length > 20 ? ', ...' : ''}], Started announced ${caseCount}`;
}
