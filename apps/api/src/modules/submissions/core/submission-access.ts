import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';
import { UNFINISHED_STATUSES } from '@libs/database';
import type {
  CaseStatus,
  Submission,
  SubmissionCase,
  SubmissionStatus,
} from '@libs/database';
import type { ProblemAccessView } from '../../problems/core/problem-access';

/** The site-wide source visibility that a problem's `F` setting follows. */
export const SITE_SOURCE_VISIBILITY = 'S';
/** Only staff may filter by these status codes. */
const STAFF_ONLY_CODES: ReadonlySet<string> = new Set([
  'IE',
  'QU',
  'P',
  'G',
  'D',
  'SC',
]);

export type DetailAccess = 'granted' | 'denied' | 'if-solved';

/**
 * Whether the viewer may read a submission's source: `sign_in` for visitors,
 * `solve_first` until an `if-solved` viewer has solved the problem, `hidden`
 * when `detailAccess` denies it.
 */
export const SOURCE_ACCESS = [
  'granted',
  'sign_in',
  'solve_first',
  'hidden',
] as const;
export type SourceAccess = (typeof SOURCE_ACCESS)[number];

export interface SubmissionProblemView extends ProblemAccessView {
  submissionSourceVisibility: string;
}

export interface DetailAccessFacts {
  ownerId: string;
  problem: SubmissionProblemView;
  canEdit: boolean;
  /** Edits the submission's contest (or every contest). */
  isContestEditor: boolean;
}

/** A problem's `F` follows the site setting. */
export const sourceVisibilityOf = (
  problem: Pick<SubmissionProblemView, 'submissionSourceVisibility'>,
): string =>
  problem.submissionSourceVisibility === 'F'
    ? SITE_SOURCE_VISIBILITY
    : problem.submissionSourceVisibility;

/**
 * Contest editors see every submission of their contest, but a problem
 * suggester sees only problems they can edit, not the whole suggestion pool.
 */
export function detailAccess(
  principal: Principal,
  { ownerId, problem, canEdit, isContestEditor }: DetailAccessFacts,
): DetailAccess {
  if (
    canEdit ||
    isContestEditor ||
    hasPermission(principal, 'judge.view_all_submission')
  )
    return 'granted';
  if (ownerId === principal.userId) return 'granted';
  const visibility = sourceVisibilityOf(problem);
  const isTester = problem.testers.includes(principal.userId);
  if (visibility === 'A' || (visibility === 'O' && isTester)) return 'granted';
  return visibility === 'S' && (problem.isPublic || isTester)
    ? 'if-solved'
    : 'denied';
}

/**
 * The source rule on top of `detailAccess`: never for visitors, and an
 * `if-solved` grant needs the viewer to have solved the problem (`hasSolved`,
 * by `IS_SOLVED`).
 */
export function sourceAccessOf(
  principal: Principal | null,
  access: DetailAccess,
  hasSolved: boolean,
): SourceAccess {
  if (!principal) return 'sign_in';
  if (access === 'granted' || (access === 'if-solved' && hasSolved))
    return 'granted';
  return access === 'if-solved' ? 'solve_first' : 'hidden';
}

export interface CaseVisibility {
  cases: 'all' | 'batches' | 'none';
  feedback: boolean;
  output: boolean;
}

/** What a viewer sees of the test results. Editors see everything once they may read the source. */
export function caseVisibility(
  principal: Principal | null,
  problem: {
    testcaseResultVisibility: string;
    testcaseVisibility: string;
    allowViewFeedback: boolean;
  },
  {
    canEdit,
    isInContest,
    readsSource,
  }: { canEdit: boolean; isInContest: boolean; readsSource: boolean },
): CaseVisibility {
  return {
    // Setting `A` shows every case, `B` batch summaries, anything else only the totals.
    cases:
      principal?.isSuperuser ||
      (canEdit && readsSource) ||
      problem.testcaseResultVisibility === 'A'
        ? 'all'
        : problem.testcaseResultVisibility === 'B'
          ? 'batches'
          : 'none',
    // Feedback and output describe the code's run on jury data, so both need source access.
    feedback:
      readsSource &&
      (principal?.isSuperuser === true || canEdit || problem.allowViewFeedback),
    // `A` always shows the output, `C` only outside contests, `O` only to editors.
    output:
      readsSource &&
      (canEdit ||
        problem.testcaseVisibility === 'A' ||
        (problem.testcaseVisibility === 'C' && !isInContest)),
  };
}

/** An internal error's `error` is the judge's own message, which can quote jury data (a checker's `FAIL` line). */
export const isInternalError = ({
  status,
  result,
}: Pick<Submission, 'status' | 'result'>): boolean =>
  status === 'IE' || result === 'IE';

/**
 * The only gate on `error`. An internal error's message reaches only problem
 * editors, and compile messages reach anyone who sees the submission.
 */
export const shownError = (
  submission: Pick<Submission, 'status' | 'result' | 'error'>,
  canEdit: boolean,
): string | null =>
  canEdit || !isInternalError(submission) ? submission.error : null;

/** What a list row shows of a submission's test results: every case, the batch summaries, or nothing. */
export type ListCaseUnit = 'case' | 'batch';

export interface ListCaseFacts {
  ownerId: string;
  /** The submission was made in a contest. */
  inContest: boolean;
  problem: SubmissionProblemView & {
    testcaseResultVisibility: string;
    testcaseVisibility: string;
    allowViewFeedback: boolean;
    isDeleted: boolean;
  };
  canEdit: boolean;
}

/**
 * Stricter than the submission page, because a row does not look up the contest
 * list. Do not loosen it without adding that check.
 */
export function listCaseUnit(
  principal: Principal | null,
  { ownerId, inContest, problem, canEdit }: ListCaseFacts,
): ListCaseUnit | null {
  if (!principal || problem.isDeleted) return null;
  const { cases } = caseVisibility(principal, problem, {
    canEdit,
    isInContest: false,
    readsSource: false,
  });
  if (cases === 'none') return null;
  const access = detailAccess(principal, {
    ownerId,
    problem,
    canEdit,
    isContestEditor: false,
  });
  if (access !== 'granted') return null;
  const seesEveryRow =
    canEdit || hasPermission(principal, 'judge.view_all_submission');
  if (inContest && ownerId !== principal.userId && !seesEveryRow) return null;
  return cases === 'all' ? 'case' : 'batch';
}

export interface BatchSummary {
  batch: number;
  status: CaseStatus;
  points: number;
  total: number;
}

/**
 * Per batch, the smallest points, the largest total and the first status that
 * is not AC.
 */
export function batchSummaries(
  cases: readonly SubmissionCase[],
): BatchSummary[] {
  const batches = new Map<number, SubmissionCase[]>();
  for (const testCase of cases) {
    if (testCase.batch === null) continue;
    const members = batches.get(testCase.batch) ?? [];
    members.push(testCase);
    batches.set(testCase.batch, members);
  }
  return [...batches].map(([batch, members]) => ({
    batch,
    status: (members.find((member) => member.status !== 'AC') ?? members[0])
      .status,
    points: Math.min(...members.map((member) => member.points)),
    total: Math.max(...members.map((member) => member.total)),
  }));
}

/** The list filter field that holds a staff-only code, for everyone but staff and superusers. */
export function staffOnlyFilter(
  principal: Principal | null,
  filters: { result?: readonly string[]; status?: readonly string[] },
): 'result' | 'status' | null {
  if (principal?.isStaff || principal?.isSuperuser) return null;
  if (filters.result?.some((code) => STAFF_ONLY_CODES.has(code)))
    return 'result';
  return filters.status?.some((code) => STAFF_ONLY_CODES.has(code))
    ? 'status'
    : null;
}

export const isSubmissionLocked = (
  lockedAfter: Date | null,
  now = new Date(),
): boolean => lockedAfter !== null && lockedAfter < now;

export interface SubmissionActionFacts {
  isOwner: boolean;
  status: SubmissionStatus;
  isRejected: boolean;
  rejudgedDate: Date | null;
  lockedAfter: Date | null;
  /** `ProblemAccess.canEdit` on the submission's problem (no contest scope). */
  canEditProblem: boolean;
  /** Its language takes an uploaded file, so it has no source text. */
  isFileOnlyLanguage: boolean;
}

export interface SubmissionActions {
  canAbort: boolean;
  canRejudge: boolean;
  canReject: boolean;
  canLock: boolean;
  canOverrideScore: boolean;
  canShare: boolean;
}

export const mayAbortSubmission = (
  principal: Principal,
  {
    isOwner,
    rejudgedDate,
  }: Pick<SubmissionActionFacts, 'isOwner' | 'rejudgedDate'>,
): boolean =>
  hasPermission(principal, 'judge.abort_any_submission') ||
  (isOwner && rejudgedDate === null);

export const mayRejudgeSubmission = (
  principal: Principal,
  canEditProblem: boolean,
): boolean =>
  canEditProblem && hasPermission(principal, 'judge.rejudge_submission');

export const mayRejectSubmission = (
  principal: Principal,
  canEditProblem: boolean,
): boolean =>
  canEditProblem && hasPermission(principal, 'judge.reject_submission');

export const mayLockSubmission = (
  principal: Principal,
  canEditProblem: boolean,
): boolean =>
  canEditProblem && hasPermission(principal, 'judge.lock_submission');

/** Gates the manual score override. */
export const mayOverrideSubmissionScore = (
  principal: Principal,
  canEditProblem: boolean,
): boolean =>
  canEditProblem && hasPermission(principal, 'judge.change_submission');

/** Judging still has to write these: a rejudge would only cost them their place in the queue. */
export const UNJUDGED_STATUSES: readonly SubmissionStatus[] = [
  ...UNFINISHED_STATUSES,
  'PD',
];

const isJudged = (status: SubmissionStatus): boolean =>
  !UNJUDGED_STATUSES.includes(status);

/**
 * The share route's synchronous rules (owner only, judged or compile error,
 * text source); the contest and source-visibility refusals come from the route
 * itself.
 */
const mayShareSubmission = ({
  isOwner,
  status,
  isFileOnlyLanguage,
}: SubmissionActionFacts): boolean =>
  isOwner && (status === 'D' || status === 'CE') && !isFileOnlyLanguage;

/**
 * The action flags a viewer may use on one submission; each is the rule its
 * action endpoint checks. A visitor may use none.
 */
export function submissionActions(
  principal: Principal | null,
  facts: SubmissionActionFacts,
  now = new Date(),
): SubmissionActions {
  if (!principal)
    return {
      canAbort: false,
      canRejudge: false,
      canReject: false,
      canLock: false,
      canOverrideScore: false,
      canShare: false,
    };
  return {
    canAbort:
      UNFINISHED_STATUSES.includes(facts.status) &&
      mayAbortSubmission(principal, facts),
    canRejudge:
      mayRejudgeSubmission(principal, facts.canEditProblem) &&
      !isSubmissionLocked(facts.lockedAfter, now) &&
      (isJudged(facts.status) || (facts.status === 'PD' && facts.isRejected)),
    canReject:
      mayRejectSubmission(principal, facts.canEditProblem) &&
      !UNFINISHED_STATUSES.includes(facts.status),
    canLock: mayLockSubmission(principal, facts.canEditProblem),
    canOverrideScore:
      mayOverrideSubmissionScore(principal, facts.canEditProblem) &&
      isJudged(facts.status),
    canShare: mayShareSubmission(facts),
  };
}
