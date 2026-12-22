import type { ContestFormat, ProblemCell } from './format';
import {
  parseKnownConfig,
  roundScore,
  rowsByProblem,
  unfrozen,
} from './shared';

export interface FinalSubmissionConfig {
  [key: string]: boolean;
  /** Judge the pending submissions when the contest ends; false: only on an editor's request. */
  autoJudge: boolean;
}

/**
 * Each problem's last judged submission counts, so a `PD` one does not replace
 * it. There are no times and no tiebreak.
 */
export const finalSubmissionFormat: ContestFormat<FinalSubmissionConfig> = {
  parseConfig: (raw) =>
    parseKnownConfig<FinalSubmissionConfig>(raw, { autoJudge: true }),
  score(rows, _config, context) {
    let score = 0;
    const formatData: Record<string, ProblemCell> = {};
    const judged = rows.filter((scored) => scored.status !== 'PD');
    for (const [problemId, problemRows] of rowsByProblem(judged)) {
      const latest = problemRows.at(-1)!;
      formatData[problemId] = { points: latest.points, time: 0 };
      score += latest.points;
    }
    return unfrozen({
      score: roundScore(score, context.pointsPrecision),
      cumtime: 0,
      tiebreaker: 0,
      formatData,
    });
  },
  firstSolveTime: () => null,
};
