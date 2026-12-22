import { Module } from '@nestjs/common';
import {
  bridgeConfig,
  ENV,
  EnvModule,
  JobsModule,
  QueueModule,
  RedisModule,
} from '@libs/common';
import { DatabaseModule } from '@libs/database';
import { judgingJobs, SubmissionEventsService } from '@libs/judging';
import { BRIDGE_TIMINGS, DEFAULT_BRIDGE_TIMINGS } from './bridge-timings';
import { DispatcherService } from './dispatch/dispatcher.service';
import {
  ACCEPT_CLOCK,
  GRACE_CLOCK,
  HANDSHAKE_CLOCK,
  TIMER_CLOCK,
} from './clock';
import { GenerationsRepository } from './generations/generations.repository';
import { GenerationsService } from './generations/generations.service';
import { JudgesRepository } from './judges/judges.repository';
import { JudgeLinkServer } from './link/judge-link.server';
import { GenerationTransfer } from './link/generation-transfer';
import { SourceFetch } from './link/source-fetch';
import { ProblemDataWrites } from './submissions/problem-data-writes';
import { RunWritesRepository } from './submissions/run-writes.repository';
import { RunsService } from './submissions/runs.service';
import { SubmissionsRepository } from './submissions/submissions.repository';
import { bridgeTuning } from './bridge-tuning';

/** The judge side of the bridge: the gRPC link, dispatch and the run writes. `BridgeModule` adds the api's commands and the start/stop/resync loop. */
@Module({
  imports: [
    EnvModule.forRoot(bridgeConfig, bridgeTuning),
    DatabaseModule.forRoot(ENV),
    QueueModule,
    RedisModule,
    JobsModule.register(judgingJobs.graded),
  ],
  providers: [
    { provide: BRIDGE_TIMINGS, useValue: DEFAULT_BRIDGE_TIMINGS },
    { provide: ACCEPT_CLOCK, useValue: TIMER_CLOCK },
    { provide: GRACE_CLOCK, useValue: TIMER_CLOCK },
    { provide: HANDSHAKE_CLOCK, useValue: TIMER_CLOCK },
    SubmissionsRepository,
    RunWritesRepository,
    ProblemDataWrites,
    SubmissionEventsService,
    RunsService,
    GenerationsRepository,
    GenerationsService,
    DispatcherService,
    JudgesRepository,
    SourceFetch,
    GenerationTransfer,
    JudgeLinkServer,
  ],
  exports: [
    BRIDGE_TIMINGS,
    SubmissionsRepository,
    RunsService,
    GenerationsRepository,
    GenerationsService,
    DispatcherService,
    GenerationsRepository,
    JudgesRepository,
    JudgeLinkServer,
  ],
})
export class BridgeCoreModule {}
