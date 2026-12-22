import { isSolvedCell } from '@libs/contests';
import type { ProblemCell } from '@libs/contests';
import {
  UNCOUNTED_ATTEMPT_STATUSES,
  UNFINISHED_STATUSES,
} from '@libs/database';
import type { SubmissionResult, SubmissionStatus } from '@libs/database';
import type { ContestProblemViewerResultResponse } from './dto/contest-detail.response';

export interface OwnSubmission {
  problem: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
}

export interface ViewerResultInput {
  problems: readonly { problemId: string; points: number }[];
  /** The viewer's cells as the board shows them to the viewer (`standingOf`). */
  cells: Record<string, ProblemCell>;
  submissions: readonly OwnSubmission[];
}

const isCountedAttempt = (submission: OwnSubmission) =>
  !UNCOUNTED_ATTEMPT_STATUSES.includes(submission.status);
/** Queued, judging, or held for final judging, which skips a rejected row. */
const isAwaitingVerdict = ({ status, result }: OwnSubmission) =>
  UNFINISHED_STATUSES.includes(status) || (status === 'PD' && result !== 'RJ');

/** Per problem id, the viewer's own result; every problem of the contest has an entry. */
export function viewerProblemResults({
  problems,
  cells,
  submissions,
}: ViewerResultInput): Map<string, ContestProblemViewerResultResponse> {
  return new Map(
    problems.map(({ problemId, points }) => {
      const own = submissions.filter(
        (submission) => submission.problem === problemId,
      );
      const cell = cells[problemId] ?? null;
      return [
        problemId,
        {
          cell,
          isSolved: isSolvedCell(cell, points),
          attempts: own.filter(isCountedAttempt).length,
          hasPendingSubmission: own.some(isAwaitingVerdict),
        },
      ];
    }),
  );
}
