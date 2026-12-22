import { Injectable } from '@nestjs/common';
import {
  ARCHIVE_MAX_BYTES,
  PolygonApiError,
  PolygonClient,
  ProblemDataFilesService,
  variantOf,
} from '@libs/problems';
import type { PolygonSource } from '@libs/problems';
import type { ImportTracker } from '../import-tracker';
import { PolygonImportError } from '../polygon-import.error';

@Injectable()
export class PackageDownload {
  constructor(
    private readonly polygon: PolygonClient,
    private readonly dataFiles: ProblemDataFilesService,
  ) {}

  /** A Polygon failure (refused credentials, package not built for Linux, too large) is shown to the requester. */
  async run(
    jobId: string,
    source: PolygonSource,
    tracker: ImportTracker,
  ): Promise<void> {
    const destination = await this.dataFiles.importPackagePath(jobId);
    await tracker.progress({ step: 'downloading', done: 0, total: null });
    try {
      await this.polygon.downloadPackage(source, destination, {
        maxBytes: ARCHIVE_MAX_BYTES,
        type: variantOf(source.packageType ?? 'full'),
        onProgress: (done, total) =>
          void tracker.progress({ step: 'downloading', done, total }),
      });
    } catch (error) {
      if (error instanceof PolygonApiError)
        throw new PolygonImportError(`Polygon: ${error.message}`, error.code);
      throw error;
    }
  }
}
