import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';
import type { Problem } from '@libs/database';
import { POLYGON_SYNC_PERMISSION, ProblemAccess } from '@libs/problems';
import type { PolygonImportJob } from '@libs/problems';
import { PolygonImportError } from '../polygon-import.error';

const notImportable = (message: string) =>
  new PolygonImportError(message, 'problem_not_importable');

export const codeTaken = (job: PolygonImportJob) =>
  new PolygonImportError(
    `problem with code ${job.code} already exists`,
    'problem_code_taken',
  );

/**
 * An update finds its problem by id (a rename may have given its code to
 * another problem); jobs queued before `problemId` existed, and creates, go by
 * code.
 */
export function targetFilter(
  job: PolygonImportJob,
): { _id: string } | { code: string } {
  return job.mode === 'update' && job.problemId
    ? { _id: job.problemId }
    : { code: job.code };
}

/** Refuses a job that may not write to `existing`, the problem it names (null: there is none). */
export function assertImportable(
  job: PolygonImportJob,
  existing: Problem | null,
): void {
  if (existing && existing.code !== job.code && job.mode === 'update')
    throw new PolygonImportError(
      'The problem was renamed since the import was queued',
      'problem_changed',
    );
  if (existing?.deletedAt)
    throw notImportable(`problem with code ${job.code} is deleted`);
  if (job.mode === 'create' && existing) throw codeTaken(job);
  if (job.mode === 'update' && !existing)
    throw new PolygonImportError(
      `problem with code ${job.code} not found`,
      'problem_not_found',
    );
  if (existing) assertTakesImports(job, existing);
  assertStillLinked(job, existing);
}

function assertTakesImports(job: PolygonImportJob, existing: Problem): void {
  if (existing.mirrorOf !== null)
    throw notImportable(
      'a mirror problem takes its test data from the source problem',
    );
  if (existing.isManuallyManaged)
    throw notImportable('the problem is manually managed');
  if (existing.isFullMarkup !== job.isFullMarkup)
    throw notImportable(
      'the problem markup mode changed since the import was queued',
    );
}

/** A sync of a problem that was unlinked (or re-linked elsewhere) after it was queued is refused. */
function assertStillLinked(
  job: PolygonImportJob,
  existing: Problem | null,
): void {
  if (
    job.polygon?.purpose === 'sync' &&
    existing?.polygonLink?.problemId !== job.polygon.problemId
  )
    throw new PolygonImportError(
      `the problem is no longer linked to Polygon problem ${job.polygon.problemId}`,
      'problem_unlinked',
    );
}

/**
 * A sync runs as its requester, often much later, so the rights are checked
 * again on every run.
 */
export function assertSyncRequester(
  requester: Principal | null,
  problem: Problem,
): void {
  if (
    !requester ||
    !hasPermission(requester, POLYGON_SYNC_PERMISSION) ||
    !ProblemAccess.canEdit(requester, ProblemAccess.accessView(problem))
  )
    throw new PolygonImportError(
      'the requesting user may no longer sync this problem',
      'requester_forbidden',
    );
}
