import {
  earnedAll,
  partialPoints,
  POINTS_DECIMALS,
  pythonRound,
} from '@libs/judging';
import type {
  ContestFormat,
  ProblemCell,
  ScoringProblem,
  ScoringRow,
} from './format';
import {
  bestOf,
  parseKnownConfig,
  roundScore,
  rowsByProblem,
  unfrozen,
} from './shared';

export interface Ioi16Config {
  [key: string]: boolean;
  /**
   * Scoring ignores it, and every cell's time is 0. It only turns the
   * first-solve mark on.
   */
  cumtime: boolean;
}

/**
 * Each case outside a batch gets its own key, because the divisors count every
 * plain case.
 */
export function batchMinima(
  cases: readonly { points: number; batch: number | null }[],
): Record<string, number> {
  const minima: Record<string, number> = {};
  for (const [index, testCase] of cases.entries()) {
    const batch = testCase.batch ?? 0;
    const key = batch > 0 ? String(batch) : `case-${index}`;
    minima[key] =
      key in minima ? Math.min(minima[key], testCase.points) : testCase.points;
  }
  return minima;
}

interface DataCase {
  type: 'C' | 'S' | 'E';
  points: number | null;
  isPretest?: boolean;
}

/**
 * Adds the points of each batch start and each plain case. A full run's divisor
 * leaves out the plain pretests.
 */
function batchAndPlainPoints(
  cases: readonly DataCase[],
  withPlainPretests: boolean,
): number {
  let total = 0;
  let inBatch = false;
  for (const testCase of cases) {
    if (testCase.type === 'E') inBatch = false;
    else if (testCase.type === 'S') {
      inBatch = true;
      total += testCase.points ?? 0;
    } else if (!inBatch && (withPlainPretests || !testCase.isPretest))
      total += testCase.points ?? 0;
  }
  return total;
}

/**
 * The divisor of a full run. The judge grades a plain pretest case at 0 there
 * (`Pass::FullRunPretest` in judge-v2), so only batches and plain test cases
 * count.
 */
export const dataPoints = (cases: readonly DataCase[]): number =>
  batchAndPlainPoints(cases, false);

/** The divisor of a pretest-only run, which includes the plain pretests. */
export const allDataPoints = (cases: readonly DataCase[]): number =>
  batchAndPlainPoints(cases, true);

/**
 * A row's batch points count only once its run graded every case (D); an AB, IE
 * or in-flight run may have stopped inside a batch.
 */
const gradedBatchPoints = (scored: ScoringRow): Record<string, number> =>
  scored.status === 'D' ? (scored.batchPoints ?? {}) : {};

/**
 * Per batch the best across the rows of one kind of run (pretest-only or full):
 * their batch keys overlap but their divisors differ.
 */
function bestBatches(
  problemRows: readonly ScoringRow[],
  isPretestRun: boolean,
): number[] {
  const best: Record<string, number> = {};
  for (const scored of problemRows)
    if (scored.isPretested === isPretestRun)
      for (const [batch, points] of Object.entries(gradedBatchPoints(scored)))
        best[batch] = Math.max(best[batch] ?? points, points);
  return Object.values(best);
}

/**
 * Only all of the run's points give exactly the contest points, which counts as
 * solved. A partial result stays below them even after rounding.
 */
function scaledPoints(
  batches: readonly number[],
  divisor: number,
  problemPoints: number,
): number {
  if (!divisor) return 0;
  const earned = batches.reduce((sum, batch) => sum + batch, 0);
  if (earnedAll(earned, divisor)) return problemPoints;
  const scale = problemPoints / divisor;
  const points = pythonRound(
    batches.reduce((sum, batch) => sum + batch * scale, 0),
    POINTS_DECIMALS,
  );
  return partialPoints(points, problemPoints);
}

/**
 * Takes the better of full and pretest-only runs, so that a pretest-only pass
 * shows the pretests' share. A problem with no case points takes its best
 * submission's points.
 */
function problemPoints(
  problemRows: readonly ScoringRow[],
  problem: ScoringProblem | undefined,
): number {
  if (!problem) return 0;
  const fullRun = problem.dataPoints ?? 0;
  const pretestRun = problem.allDataPoints ?? 0;
  if (!fullRun && !pretestRun) return bestOf(problemRows).points;
  return Math.max(
    scaledPoints(bestBatches(problemRows, false), fullRun, problem.points),
    scaledPoints(bestBatches(problemRows, true), pretestRun, problem.points),
  );
}

/**
 * Per batch, the best across all submissions, scaled to the contest points.
 * There are no times.
 */
export const ioi16Format: ContestFormat<Ioi16Config> = {
  parseConfig: (raw) => parseKnownConfig<Ioi16Config>(raw, { cumtime: false }),
  score(rows, _config, context) {
    const problems = new Map(
      context.problems.map((problem) => [problem.problemId, problem]),
    );
    let score = 0;
    const formatData: Record<string, ProblemCell> = {};
    for (const [problemId, problemRows] of rowsByProblem(rows)) {
      const points = problemPoints(problemRows, problems.get(problemId));
      formatData[problemId] = { points, time: 0 };
      score += points;
    }
    return unfrozen({
      score: roundScore(score, context.pointsPrecision),
      cumtime: 0,
      tiebreaker: 0,
      formatData,
    });
  },
  firstSolveTime: (cell, config) =>
    config.cumtime ? (cell.time as number) : null,
};
