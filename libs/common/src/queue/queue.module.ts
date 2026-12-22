import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import type { RedisConfig } from '../env/config-parts';
import { ENV } from '../env/env';
import { JobWorkersDrain } from './job-workers-drain';

/**
 * BullMQ gets only the URL and opens its own connections. It needs
 * `maxRetriesPerRequest: null` on blocking ones, which the shared `REDIS`
 * client does not set.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ENV],
      useFactory: ({ redisUrl }: RedisConfig) => ({
        connection: { url: redisUrl },
      }),
    }),
    DiscoveryModule,
  ],
  providers: [JobWorkersDrain],
  exports: [BullModule],
})
export class QueueModule {}
