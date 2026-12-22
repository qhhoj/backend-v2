import type { CaseStatus, SubmissionCase } from '@libs/database';

/**
 * A submission's result is its worst case, in this order from best to worst.
 */
export const CASE_SEVERITY: readonly CaseStatus[] = [
  'SC',
  'AC',
  'WA',
  'MLE',
  'TLE',
  'IR',
  'RTE',
  'OLE',
];

export type GradableCase = Pick<
  SubmissionCase,
  'status' | 'time' | 'memory' | 'points' | 'total' | 'batch'
>;

export interface CaseTotals {
  time: number;
  memory: number;
  result: CaseStatus;
  casePoints: number;
  caseTotal: number;
}

/**
 * Rounds exact ties to the even neighbour, unlike `toFixed`. This keeps
 * rescored points equal to those of rows imported from the old site.
 */
export function pythonRound(value: number, digits: number): number {
  const rounded = Number(value.toFixed(digits));
  // Scaling by a power of two is exact: a tie is an odd number of half-units.
  const halves = value * 2 ** (digits + 1);
  if (!Number.isInteger(halves) || halves % 2 === 0) return rounded;
  // The tie's decimal expansion has digits + 1 decimals; dropping the trailing 5 rounds toward zero.
  const towardZero = value.toFixed(digits + 1).slice(0, -1);
  const lastDigit = towardZero.endsWith('.')
    ? towardZero.at(-2)
    : towardZero.at(-1);
  return Number(lastDigit) % 2 === 0 ? Number(towardZero) : rounded;
}

/** Within float noise of the total counts as every point earned. */
const FULL_EPSILON = 1e-9;

/** Every point of `total` earned, up to float noise. */
export const earnedAll = (points: number, total: number): boolean =>
  points >= total - FULL_EPSILON;

/** The largest value with `decimals` decimals strictly below `total`, and 0 at least. */
const stepBelow = (total: number, decimals: number): number =>
  Math.max(0, Math.round(total * 10 ** decimals) - 1) / 10 ** decimals;

/**
 * Sums to one decimal, but only a full score reaches the total: a near miss
 * such as 9.96 of 10 stays a tenth below it.
 */
function roundedSums(
  points: number,
  total: number,
): Pick<CaseTotals, 'casePoints' | 'caseTotal'> {
  const caseTotal = pythonRound(total, 1);
  if (earnedAll(points, total)) return { casePoints: caseTotal, caseTotal };
  return {
    casePoints: Math.min(pythonRound(points, 1), stepBelow(caseTotal, 1)),
    caseTotal,
  };
}

/**
 * Time and memory are the largest over the cases. A batch adds its smallest
 * points and its largest total.
 */
export function gradeCases(cases: readonly GradableCase[]): CaseTotals {
  let time = 0;
  let memory = 0;
  let severity = 0;
  let points = 0;
  let total = 0;
  const batches = new Map<number, { points: number; total: number }>();
  for (const testCase of cases) {
    time = Math.max(time, testCase.time);
    memory = Math.max(memory, testCase.memory);
    severity = Math.max(severity, CASE_SEVERITY.indexOf(testCase.status));
    if (testCase.batch === null) {
      points += testCase.points;
      total += testCase.total;
      continue;
    }
    const batch = batches.get(testCase.batch);
    batches.set(
      testCase.batch,
      batch
        ? {
            points: Math.min(batch.points, testCase.points),
            total: Math.max(batch.total, testCase.total),
          }
        : { points: testCase.points, total: testCase.total },
    );
  }
  for (const batch of batches.values()) {
    points += batch.points;
    total += batch.total;
  }
  return {
    time,
    memory,
    result: CASE_SEVERITY[severity],
    ...roundedSums(points, total),
  };
}

/** Decimals that a submission's points and an ioi16 cell keep. */
export const POINTS_DECIMALS = 3;

/**
 * Points already rounded to `POINTS_DECIMALS` for a result short of full: at
 * most 0.001 below `fullPoints`, so rounding alone never gives full marks.
 */
export const partialPoints = (points: number, fullPoints: number): number =>
  Math.min(points, stepBelow(fullPoints, POINTS_DECIMALS));

/**
 * Only cases that earn their whole total reach the problem's points. A near
 * miss stays below, and a non-partial problem then scores 0.
 */
export function submissionPoints(
  casePoints: number,
  caseTotal: number,
  problemPoints: number,
  isPartial: boolean,
): number {
  const points =
    caseTotal > 0
      ? pythonRound((casePoints / caseTotal) * problemPoints, POINTS_DECIMALS)
      : 0;
  if (casePoints >= caseTotal) return points;
  return isPartial ? partialPoints(points, problemPoints) : 0;
}
