/**
 * Competition ranks (1, 1, 3) for rows sorted best first. `firstRank` is the
 * rank of the first row, so that page 2 continues page 1.
 */
export function competitionRanks<Row>(
  sorted: readonly Row[],
  same: (previous: Row, row: Row) => boolean,
  firstRank = 1,
): number[] {
  let rank = firstRank;
  return sorted.map((row, index) => {
    if (index > 0 && !same(sorted[index - 1], row)) rank = firstRank + index;
    return rank;
  });
}
