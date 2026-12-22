import { Injectable } from '@nestjs/common';
import { hasPermission } from '@libs/auth';
import type { Permission } from '@libs/auth';
import { DAY_MS } from '@libs/common';
import type { Problem } from '@libs/database';
import { chargedOrganization, ProblemAccess } from '@libs/problems';
import type { PolygonImportJob } from '@libs/problems';
import { ActivePrincipalRepository } from '../../active-principal.repository';
import { PolygonImportError, SyncDeferredError } from '../polygon-import.error';
import type { ImportTarget, TargetSettings } from '../polygon-import.types';
import { syncedValuesOf } from '../read/local-edits';
import { assertImportable, assertSyncRequester } from './check-target';
import { ImportTargetRepository } from './import-target.repository';
import { RunningContestsRepository } from './running-contests.repository';

const FULL_MARKUP_PERMISSION: Permission = 'judge.problem_full_markup';

/**
 * How long an automatic sync may wait for running contests (from when it was
 * queued) before it fails with `problem_in_running_contest`.
 */
const MAX_SYNC_DEFERRAL_MS = 7 * DAY_MS;

/** Whether the stored problem, the requester and the running contests allow an import. */
@Injectable()
export class ImportChecks {
  constructor(
    private readonly targets: ImportTargetRepository,
    private readonly principals: ActivePrincipalRepository,
    private readonly runningContests: RunningContestsRepository,
  ) {}

  /** The problem the import writes to. The commit checks it once more. */
  async resolveTarget(
    job: PolygonImportJob,
    queuedAt: Date,
  ): Promise<ImportTarget> {
    const target = await this.findTarget(job);
    await this.assertNoRunningContest(job, queuedAt);
    await this.assertFullMarkupWriter(job);
    return target;
  }

  /**
   * An automatic sync never changes a problem in a running contest. It is
   * checked before the download and again under the data lock, and waits up to
   * a week.
   */
  async assertNoRunningContest(
    job: PolygonImportJob,
    queuedAt: Date,
  ): Promise<void> {
    if (job.polygon?.trigger !== 'auto') return;
    const now = new Date();
    const until = await this.runningContests.runningUntil(job.code, now);
    if (!until) return;
    const deadline = new Date(queuedAt.getTime() + MAX_SYNC_DEFERRAL_MS);
    if (now >= deadline)
      throw new PolygonImportError(
        'a contest using the problem was still running a week after the automatic sync was queued; sync it by hand',
        'problem_in_running_contest',
        { until: until.toISOString() },
      );
    throw new SyncDeferredError(until < deadline ? until : deadline);
  }

  private async findTarget(job: PolygonImportJob): Promise<ImportTarget> {
    const existing = await this.targets.find(job);
    assertImportable(job, existing);
    if (!existing) return null;
    const requester = job.polygon
      ? await this.principals.find(job.requesterId)
      : null;
    const isSync = job.polygon?.purpose === 'sync';
    if (isSync) assertSyncRequester(requester, existing);
    if (
      job.expectedDataVersion !== undefined &&
      existing.dataVersion !== job.expectedDataVersion
    )
      throw new PolygonImportError(
        'Test data changed since the import was queued',
        'problem_changed',
      );
    return {
      dataVersion: existing.dataVersion,
      dataBytes: existing.dataBytes ?? 0,
      storageOrganizationId: chargedOrganization(
        { isSuperuser: requester?.isSuperuser ?? false },
        ProblemAccess.accessView(existing),
      ),
      settings: isSync
        ? await this.settingsOf(existing._id, existing.toObject())
        : null,
    };
  }

  /** The values come from the problem as loaded; the revisions are read only for a link without the record. */
  private async settingsOf(
    problemId: string,
    problem: Problem,
  ): Promise<TargetSettings> {
    const imported = problem.polygonLink?.importedSettings ?? null;
    return {
      values: syncedValuesOf(problem),
      imported,
      revisedFields: imported
        ? []
        : await this.targets.fieldsRevisedSinceImport(problemId),
    };
  }

  /**
   * The editor's rule: statement text on a full-markup problem needs
   * `judge.problem_full_markup` from the person who started the import.
   */
  private async assertFullMarkupWriter(job: PolygonImportJob): Promise<void> {
    if (!job.isFullMarkup) return;
    const requester = await this.principals.find(job.requesterId);
    if (!requester || !hasPermission(requester, FULL_MARKUP_PERMISSION))
      throw new PolygonImportError(
        `Full markup requires ${FULL_MARKUP_PERMISSION}`,
        'requester_forbidden',
      );
  }
}
