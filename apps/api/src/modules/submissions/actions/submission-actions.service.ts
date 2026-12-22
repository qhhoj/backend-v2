import { Injectable } from '@nestjs/common';
import type { Principal } from '@libs/auth';
import { AppError, InjectJob, issueError, JobProducer } from '@libs/common';
import {
  SUBMISSION_PRIORITY,
  UNFINISHED_STATUSES,
  uuidStr,
} from '@libs/database';
import type { Problem, Submission } from '@libs/database';
import {
  BridgeCommandsService,
  gradedJobOf,
  judgingJobs,
  submissionEvent,
  SubmissionEventsService,
} from '@libs/judging';
import type { SubmissionGradedJob } from '@libs/judging';
import { ContestsRepository } from '../../contests/core/contests.repository';
import { ProblemAccess } from '../../problems/core/problem-access';
import { ProblemsService } from '../../problems/core/problems.service';
import { RevisionsRepository } from '../../shared/revisions.repository';
import {
  isInternalError,
  isSubmissionLocked,
  mayAbortSubmission,
  mayLockSubmission,
  mayOverrideSubmissionScore,
  mayRejectSubmission,
  mayRejudgeSubmission,
} from '../core/submission-access';
import { SubmissionsRepository } from '../core/submissions.repository';
import { SubmissionsService } from '../core/submissions.service';
import type { ScoreOverrideDto } from './dto/score-override.dto';
import { overriddenScore } from './score-override';
import type { OverriddenScore } from './score-override';

/** `ProblemAccess.canEdit` on the problem, the edit half of every manage check. */
const editsProblem = (principal: Principal, problem: Problem): boolean =>
  ProblemAccess.canEdit(principal, ProblemAccess.accessView(problem));

/**
 * An internal error's message moves to the staff-only revision, or everyone
 * would see it. A run that did not finish loses its cases, so no batch is
 * scored.
 */
const overrideWrites = (
  submission: Submission,
  score: OverriddenScore,
  lockedAfter: Date | undefined,
) => {
  const internalError = isInternalError(submission) ? submission.error : null;
  return {
    fields: {
      ...score,
      ...(lockedAfter && { lockedAfter }),
      ...(internalError !== null && { error: null }),
      ...(submission.status !== 'D' && { cases: [] }),
    },
    changes: {
      result: { before: submission.result, after: score.result },
      points: { before: submission.points, after: score.points },
      ...(lockedAfter && {
        lockedAfter: { before: submission.lockedAfter, after: lockedAfter },
      }),
      ...(internalError !== null && {
        error: { before: internalError, after: null },
      }),
    },
  };
};

const cannotManageProblem = (): AppError =>
  new AppError(
    'forbidden',
    403,
    'You cannot manage submissions of this problem',
  );

/**
 * A deleted or tombstoned problem's submissions are history: a rejudge or
 * reject would overwrite their stored result and cases while the problem's data
 * is gone or about to be purged.
 */
function assertProblemLive(problem: { deletedAt?: Date | null }): void {
  if (!problem.deletedAt) return;
  const message = 'The problem is deleted; restore it first';
  throw issueError('problem_deleted', 409, {
    field: 'problem',
    code: 'problem_deleted',
    message,
  });
}

@Injectable()
export class SubmissionActionsService {
  constructor(
    private readonly submissions: SubmissionsRepository,
    private readonly problems: ProblemsService,
    private readonly visibility: SubmissionsService,
    private readonly contests: ContestsRepository,
    private readonly commands: BridgeCommandsService,
    private readonly events: SubmissionEventsService,
    private readonly revisions: RevisionsRepository,
    @InjectJob(judgingJobs.graded)
    private readonly graded: JobProducer<SubmissionGradedJob>,
  ) {}

  /**
   * For the owner until an admin rejudges, or with
   * `judge.abort_any_submission`. A queued run becomes AB and a finished one is
   * left alone.
   */
  async abort(principal: Principal, id: string): Promise<void> {
    const { submission } = await this.visibility.visible(
      principal,
      id,
      await this.visibility.viewerScope(principal),
    );
    const isOwner = uuidStr(submission.user) === principal.userId;
    if (
      !mayAbortSubmission(principal, {
        isOwner,
        rejudgedDate: submission.rejudgedDate,
      })
    )
      throw new AppError('forbidden', 403, 'You cannot abort this submission');
    if (!UNFINISHED_STATUSES.includes(submission.status)) return;
    if (await this.submissions.abortQueued(id)) {
      await this.notifyGraded(submission);
      await this.events.publish(
        submissionEvent(gradedJobOf(submission), 'done', 'AB'),
      );
    }
    await this.commands.publish({ type: 'abort', submissionId: id });
  }

  /**
   * Ignores the contest scope. A locked or unjudged submission is a conflict.
   */
  async rejudge(principal: Principal, id: string): Promise<void> {
    const { submission, problem } = await this.visibility.visible(
      principal,
      id,
      null,
    );
    if (!mayRejudgeSubmission(principal, editsProblem(principal, problem)))
      throw cannotManageProblem();
    assertProblemLive(problem);
    if (isSubmissionLocked(submission.lockedAfter))
      throw new AppError('conflict', 409, 'The submission is locked');
    if (submission.status === 'PD' && submission.result === 'RJ')
      return this.rejudgeRejectedPending(submission);
    if (submission.status === 'PD')
      throw new AppError(
        'conflict',
        409,
        'Pending final-submission rows are judged when the contest ends',
      );
    if (
      !(await this.submissions.resetForJudging(
        [id],
        SUBMISSION_PRIORITY.rejudge,
      ))
    )
      throw new AppError(
        'conflict',
        409,
        'The submission is still queued or being judged',
      );
    await this.events.publish(
      submissionEvent(gradedJobOf(submission), 'queued', 'QU'),
    );
    await this.commands.judge([id]);
  }

  /**
   * Returns to pending for the contest's final judging, or is queued now when
   * the contest has none.
   */
  private async rejudgeRejectedPending(submission: Submission): Promise<void> {
    const id = uuidStr(submission._id);
    await this.submissions.restorePending(id);
    const contest =
      submission.contest &&
      (await this.contests.findById(uuidStr(submission.contest)));
    if (contest && contest.formatName === 'final_submission') return;
    if (!(await this.submissions.queuePending(id, SUBMISSION_PRIORITY.rejudge)))
      return;
    await this.events.publish(
      submissionEvent(gradedJobOf(submission), 'queued', 'QU'),
    );
    await this.commands.judge([id]);
  }

  /**
   * `judge.reject_submission` on an editable problem, with no contest scope,
   * once judging is over. Logged as a `submission` revision.
   */
  async reject(principal: Principal, id: string): Promise<void> {
    const { submission, problem } = await this.visibility.visible(
      principal,
      id,
      null,
    );
    if (!mayRejectSubmission(principal, editsProblem(principal, problem)))
      throw cannotManageProblem();
    assertProblemLive(problem);
    if (!(await this.submissions.reject(id)))
      throw new AppError(
        'conflict',
        409,
        'The submission is still being judged',
      );
    await this.revisions.append({
      entity: 'submission',
      entityId: id,
      action: 'reject',
      userId: principal.userId,
      changes: {
        result: { before: submission.result, after: 'RJ' },
        points: { before: submission.points, after: 0 },
      },
      comment: '',
    });
    await this.notifyGraded(submission);
    await this.events.publish(
      submissionEvent(gradedJobOf(submission), 'done', submission.status),
    );
  }

  /**
   * Sets a manual verdict and score after judging. `lock` also locks the row,
   * so a rejudge cannot discard the override.
   */
  async overrideScore(
    principal: Principal,
    id: string,
    dto: ScoreOverrideDto,
  ): Promise<void> {
    const { submission, problem } = await this.visibility.visible(
      principal,
      id,
      null,
    );
    if (
      !mayOverrideSubmissionScore(principal, editsProblem(principal, problem))
    )
      throw cannotManageProblem();
    assertProblemLive(problem);
    const score = overriddenScore(dto, problem);
    const lockedAfter =
      dto.lock && !isSubmissionLocked(submission.lockedAfter)
        ? new Date()
        : undefined;
    const isUnchanged =
      submission.status === 'D' &&
      submission.result === score.result &&
      submission.points === score.points &&
      submission.casePoints === score.casePoints &&
      submission.caseTotal === score.caseTotal &&
      !lockedAfter;
    if (isUnchanged) return;
    const { fields, changes } = overrideWrites(submission, score, lockedAfter);
    if (
      !(await this.submissions.overrideScore(
        id,
        submission.judgeGeneration,
        fields,
      ))
    )
      throw new AppError(
        'conflict',
        409,
        'The submission is still being judged or waits for its contest to end',
      );
    await this.revisions.append({
      entity: 'submission',
      entityId: id,
      action: 'override_score',
      userId: principal.userId,
      changes,
      comment: dto.comment,
    });
    await this.notifyGraded(submission);
    await this.events.publish(
      submissionEvent(gradedJobOf(submission), 'done', 'D'),
    );
  }

  /**
   * A bulk rejudge skips a locked submission unless forced, and a single
   * rejudge refuses it.
   */
  async setLock(
    principal: Principal,
    id: string,
    locked: boolean,
  ): Promise<void> {
    const { submission, problem } = await this.visibility.visible(
      principal,
      id,
      null,
    );
    if (!mayLockSubmission(principal, editsProblem(principal, problem)))
      throw cannotManageProblem();
    // Already in the asked state: no write, no revision. Locking replaces a contest's future lock with a lock now.
    const unchanged = locked
      ? isSubmissionLocked(submission.lockedAfter)
      : submission.lockedAfter === null;
    if (unchanged) return;
    const lockedAfter = locked ? new Date() : null;
    await this.submissions.setLockedAfter(id, lockedAfter);
    await this.revisions.append({
      entity: 'submission',
      entityId: id,
      action: locked ? 'lock' : 'unlock',
      userId: principal.userId,
      changes: {
        lockedAfter: { before: submission.lockedAfter, after: lockedAfter },
      },
      comment: '',
    });
  }

  private notifyGraded(submission: Submission): Promise<boolean> {
    return this.graded.enqueue(gradedJobOf(submission));
  }
}
