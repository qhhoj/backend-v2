import { Injectable } from '@nestjs/common';
import { stat } from 'node:fs/promises';
import type { PolygonSyncStep } from '@libs/database';
import { QuotaLedger, quotaRefusalOf } from '@libs/problems';
import type { PolygonImportJob } from '@libs/problems';
import { PolygonImportError } from './polygon-import.error';
import type { ImportTarget } from './polygon-import.repository';

/** The organization quota of a Polygon download: the storage check of a package downloaded here (a create or an update, such as a sync), and the refund of the credits the api spent on a create when the import fails. */
@Injectable()
export class ImportQuota {
  constructor(private readonly ledger: QuotaLedger) {}

  /** For what the worker downloads or generates, less the test data it replaces: the api has
   * already checked an uploaded package. */
  async assertFits(
    job: PolygonImportJob,
    target: ImportTarget,
    path: string,
  ): Promise<void> {
    const organizationId = target
      ? target.storageOrganizationId
      : job.meteredOrganizationId;
    if (!organizationId) return;
    const addedBytes = (await stat(path)).size - (target?.dataBytes ?? 0);
    try {
      await this.ledger.assertStorage(organizationId, addedBytes);
    } catch (error) {
      const refusal = quotaRefusalOf(error);
      if (!refusal) throw error;
      throw new PolygonImportError(
        `the organization's storage is full: ${refusal.used} of ${refusal.limit} bytes used, the package needs ${refusal.needed} more`,
        'storage_full',
        {
          usedBytes: refusal.used,
          limitBytes: refusal.limit,
          neededBytes: refusal.needed,
        },
      );
    }
  }

  /** The credits of a failed create go back once (keyed by the job), unless the failure came after the write committed (`finishing`): the problem exists and keeps them spent. */
  async refundFailed(
    jobId: string,
    job: PolygonImportJob,
    step: PolygonSyncStep,
  ): Promise<void> {
    if (!job.charge || step === 'finishing') return;
    await this.ledger.refundOnce(`polygon-import:${jobId}`, job.charge);
  }
}
