import { Logger } from '@nestjs/common';
import type { ImportErrorParams, PolygonImportResult } from '@libs/problems';

const logger = new Logger('PolygonImport');

/**
 * Why a committed import needs a repair. The problem exists by then, so the job
 * completes with this and never reads "Import failed".
 */
export type ImportAttention = PolygonImportResult['attention'];

/** `params.step` names the step that failed, as the message does. */
const needsAttention = (
  message: string,
  params: ImportErrorParams,
): ImportAttention => ({ code: 'imported_needs_attention', params, message });

export const dataFilesFailed = (): ImportAttention =>
  needsAttention(
    'the problem was imported, but writing its data files failed',
    { step: 'writing its data files' },
  );

export type ImportStep = [name: string, work: () => Promise<unknown>];

/** Runs the steps after a commit in order, up to the first that fails. */
export async function runSteps(
  code: string,
  steps: ImportStep[],
): Promise<ImportAttention> {
  for (const [step, work] of steps)
    try {
      await work();
    } catch (error) {
      logger.error(
        `Polygon import of ${code}: committed, but ${step} failed`,
        error instanceof Error ? error.stack : String(error),
      );
      return needsAttention(`the problem was imported, but ${step} failed`, {
        step,
      });
    }
  return undefined;
}
