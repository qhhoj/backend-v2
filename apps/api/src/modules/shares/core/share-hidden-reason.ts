import { AppError, issueError } from '@libs/common';

/**
 * Why a share is withheld. Staff still read it, with the reason as a notice. So
 * does the owner, except after a takedown or the loss of the account.
 */
export const SHARE_HIDDEN_REASONS = [
  'taken_down',
  'author_unavailable',
  'problem_hidden',
  'contest_running',
  'source_hidden',
] as const;
export type ShareHiddenReason = (typeof SHARE_HIDDEN_REASONS)[number];

/** The rules that refuse sharing a submission, and showing its copy later. */
export type CopyRefusal = Extract<
  ShareHiddenReason,
  'problem_hidden' | 'contest_running' | 'source_hidden'
>;

/** Unknown, expired, taken down or by a removed author: one answer, never cached (the code may be made next). */
export const shareNotFound = () =>
  new AppError('not_found', 404, 'No such share', undefined, {
    'Cache-Control': 'no-store',
  });

const REFUSAL_MESSAGES: Record<CopyRefusal, string> = {
  problem_hidden: 'Only submissions to public problems can be shared',
  contest_running:
    'A contest that uses this problem is running, not started, or has a frozen or hidden board',
  source_hidden:
    "The problem's setter keeps submission sources to their owners and testers",
};

/**
 * Uses the codes of the submission page, so the SPA handles both alike.
 * `hidden` covers two rules, and the first issue's code names which one.
 */
export const copyRefusalError = (refusal: CopyRefusal): AppError =>
  issueError(
    refusal === 'contest_running' ? 'contest_running' : 'hidden',
    403,
    {
      field: '',
      code: refusal,
      message: REFUSAL_MESSAGES[refusal],
    },
  );
