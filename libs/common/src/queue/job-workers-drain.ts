import { WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { BeforeApplicationShutdown } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { Worker } from 'bullmq';

/**
 * Workers finish their jobs here, before the HTTP server and the shared
 * connections close. `onModuleDestroy` runs earlier, so what it closes is gone
 * for a running job.
 */
@Injectable()
export class JobWorkersDrain implements BeforeApplicationShutdown {
  constructor(private readonly discovery: DiscoveryService) {}

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers().map((worker) => worker.close()));
  }

  private workers(): Worker[] {
    const workers: Worker[] = [];
    for (const { instance } of this.discovery.getProviders()) {
      const host: unknown = instance;
      if (!(host instanceof WorkerHost)) continue;
      try {
        workers.push((host as WorkerHost<Worker>).worker);
      } catch {
        // never registered: the app closed before it initialised
      }
    }
    return workers;
  }
}
