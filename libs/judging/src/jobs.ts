import {
  defineJob,
  JOB_RETENTION,
  JOB_RETRY,
  MINUTE_MS,
  SCHEDULED_RETENTION,
} from '@libs/common';
import { OrganizationJudgingCharge, Submission, uuidStr } from '@libs/database';

/**
 * One per finished submission (D, CE, IE, AB) and per reject; the
 * submission-effects job recomputes the user's points, the problem's stats and
 * the solved sets from it.
 */
export interface SubmissionGradedJob {
  submissionId: string;
  userId: string;
  problemId: string;
}

/** From a lean (BSON UUID) or hydrated (string) submission row. */
export const gradedJobOf = (submission: {
  _id: unknown;
  user: unknown;
  problem: unknown;
}): SubmissionGradedJob => ({
  submissionId: uuidStr(submission._id),
  userId: uuidStr(submission.user),
  problemId: uuidStr(submission.problem),
});

/**
 * A resent Final enqueues the same id, which BullMQ drops while the first job
 * waits. A rejudge has a new generation. BullMQ refuses `:` in ids.
 */
export const gradedJobId = (submissionId: string, generation: number) =>
  `${submissionId}.${generation}`;

/**
 * Recomputes the points of every graded submission of the problem, then its
 * users and stats.
 */
export interface ProblemRescoreJob {
  problemId: string;
}

/** Only the run id travels: the run document holds the scope and the limits the api snapshotted. */
export interface SimilarityJob {
  runId: string;
}
/**
 * Time budget of one run. Runs go one at a time, so it also bounds the wait of
 * the next one. The api treats a run past it, plus a margin, as abandoned.
 */
export const SIMILARITY_DEADLINE_MS = 30 * MINUTE_MS;

/** How often the effects sweep runs. */
export const SWEEP_INTERVAL_MS = 10 * MINUTE_MS;

export const judgingJobs = {
  /**
   * Retries are safe, because effects are idempotent. If a job never reaches
   * Redis, the effects sweep repairs it from `effectsDueAt`.
   */
  graded: defineJob<SubmissionGradedJob>({
    queue: 'submission-graded',
    name: 'graded',
    options: { ...JOB_RETRY, ...JOB_RETENTION },
    requeueWhenStalledOut: true,
    describe: ({ submissionId }) => `Graded job of submission ${submissionId}`,
    concurrency: 4,
    needsIndexes: [Submission, OrganizationJudgingCharge],
  }),
  /**
   * No job id, so an edit during a rescore queues another one. One job runs at
   * a time, or two rescores could write older points last.
   */
  problemRescore: defineJob<ProblemRescoreJob>({
    queue: 'problem-rescore',
    name: 'rescore',
    options: { ...JOB_RETRY, ...JOB_RETENTION },
    requeueWhenStalledOut: true,
    describe: ({ problemId }) => `Rescore of problem ${problemId}`,
    oneAtATime: true,
    needsIndexes: [Submission],
  }),
  /**
   * Repairs what lost graded jobs left stale. BullMQ adds the next run when one
   * starts, so only one at a time may run.
   */
  effectsSweep: defineJob<void>({
    queue: 'effects-sweep',
    name: 'sweep',
    options: SCHEDULED_RETENTION,
    describe: () => 'Effects sweep',
    oneAtATime: true,
    schedule: {
      id: 'effects-sweep-every-10-minutes',
      every: SWEEP_INTERVAL_MS,
    },
    needsIndexes: [Submission, OrganizationJudgingCharge],
  }),
  /**
   * One attempt, because a retry would fail the same way. One run at a time,
   * because each engine child uses up to 2 GiB.
   */
  similarity: defineJob<SimilarityJob>({
    queue: 'similarity',
    name: 'compare',
    options: { attempts: 1, ...JOB_RETENTION },
    jobId: ({ runId }) => `similarity-${runId}`,
    describe: ({ runId }) => `Similarity run ${runId}`,
    oneAtATime: true,
    needsIndexes: [Submission],
  }),
};
