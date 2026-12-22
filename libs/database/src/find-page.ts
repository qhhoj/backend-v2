/**
 * One 1-based page of `rows` and the row count, read together. Takes the
 * queries unrun, so each caller keeps its own projection, sort and lean.
 */
export async function findPage<Rows>(
  rows: { skip(n: number): { limit(n: number): { exec(): Promise<Rows> } } },
  count: { exec(): Promise<number> },
  page: number,
  pageSize: number,
): Promise<{ items: Rows; total: number }> {
  const [items, total] = await Promise.all([
    rows
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .exec(),
    count.exec(),
  ]);
  return { items, total };
}
