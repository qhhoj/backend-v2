import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ProblemDataFilesService } from '@libs/problems';
import { UPLOAD_PARTS_SWEEP_MS } from './chunked-upload.limits';
import { HeldCharges } from './held-charges.service';
import { UploadPartsStore } from './upload-parts.store';
import { UploadSessionsStore } from './upload-sessions.store';

/**
 * Hourly in every API process: ends what a killed process or a gone upload
 * session left behind. `sweep` (charges and parts) also runs at each create.
 * Every step is idempotent.
 */
@Injectable()
export class UploadPartsSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UploadPartsSweeper.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly parts: UploadPartsStore,
    private readonly sessions: UploadSessionsStore,
    private readonly charges: HeldCharges,
    private readonly dataFiles: ProblemDataFilesService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.sweep();
      void this.logFailure('Dropping dead writing markers', () =>
        this.dataFiles.dropDeadMarkers(),
      );
    }, UPLOAD_PARTS_SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Never throws: a failed step is logged and the next sweep tries again. */
  async sweep(): Promise<void> {
    await this.logFailure('Giving back held charges', () =>
      this.charges.settleAbandoned(),
    );
    await this.logFailure('Sweeping chunked upload parts', () =>
      this.parts.sweep((id) => this.sessions.isOpen(id)),
    );
  }

  private async logFailure(
    step: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`${step} failed: ${(error as Error).message}`);
    }
  }
}
