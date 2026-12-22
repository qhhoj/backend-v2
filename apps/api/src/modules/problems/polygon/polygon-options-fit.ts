import { AppError } from '@libs/common';
import {
  PolygonClient,
  statementLanguagesOf,
  statementOptionsRefusal,
  testCountRefusal,
} from '@libs/problems';
import type { StatementOptions } from '@libs/problems';

/**
 * Fails a bad choice now, with the worker's code, not after the download. If
 * Polygon does not answer, the check is skipped and the worker catches it.
 */
export async function assertOptionsFit(
  polygon: PolygonClient,
  polygonId: number,
  options: StatementOptions & { maxCases: number },
): Promise<void> {
  const [statements, tests] = await Promise.all([
    polygon.statements(polygonId).catch(() => null),
    polygon.tests(polygonId).catch(() => null),
  ]);
  const refusal =
    (statements &&
      statementOptionsRefusal(statementLanguagesOf(statements), options)) ??
    (tests && testCountRefusal(tests.length, options.maxCases));
  if (refusal)
    throw new AppError(
      refusal.code,
      400,
      refusal.message,
      undefined,
      undefined,
      {
        params: refusal.params,
      },
    );
}
