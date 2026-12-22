import { Injectable, Logger } from '@nestjs/common';
import type { Principal } from '@libs/auth';
import {
  AppError,
  ENQUEUE_TIMEOUT_MS,
  HOUR_MS,
  InjectJob,
  RateLimitService,
  unique,
  withinTimeout,
} from '@libs/common';
import type { JobProducer } from '@libs/common';
import {
  contestActionState,
  contestJobs,
  isReplayFinal,
  notifyReplayBuild,
  problemLabel,
  REPLAY_FORMAT_VERSION,
  replayDelayMs,
  requestReplayBuild,
} from '@libs/contests';
import type {
  ContestReplayJob,
  ReplayEvent,
  ReplayRequestOutcome,
} from '@libs/contests';
import { ProblemsRepository } from '../../problems/core/problems.repository';
import { ContestViewerService } from '../core/contest-viewer.service';
import type { ContestDocument } from '../core/contests.repository';
import type { QueuedResponse } from '../core/dto/queued.response';
import { RankingUsersRepository } from '../ranking/ranking-users.repository';
import type { ReplayGhostResponse, ReplayResponse } from './dto/replay.dto';
import {
  REPLAY_REBUILD_LIMIT,
  REPLAY_REBUILD_WINDOW_SECONDS,
} from './rate-limits';
import { assertEnded, assertReplayReadable } from './replay-access';
import { replayRefusal, withCodedRefusals } from './replay-refusal';
import { ReplaysRepository } from './replays.repository';
import type { StoredReplayHead } from './replays.repository';

const BUILDING: ReplayResponse = {
  state: 'building',
  buildId: null,
  builtAt: null,
  chunk: 0,
  chunkCount: 0,
  participants: null,
  problems: null,
  ghosts: null,
  events: [],
};
/** Readers poll the anonymous `building` answer every few seconds; one enqueue per contest per window is plenty. */
const LAZY_BUILD_WINDOW_SECONDS = 30;
/** Readers do not restart a build that failed all its tries within this time; an editor's rebuild still does. */
const FAILED_BUILD_PAUSE_MS = HOUR_MS;

interface ChunkRequest {
  chunk: number;
  /** The `buildId` chunk 0 returned; required for `chunk > 0`. */
  build?: string;
}

const replayChanged = () =>
  replayRefusal(
    409,
    'replay_changed',
    'The replay was rebuilt; reload it from chunk 0',
  );

const notReady = () =>
  replayRefusal(404, 'replay_not_ready', 'The replay is not available yet');

/** A head of the current format, built after the end plus the settle time. */
const isServable = (
  head: StoredReplayHead,
  contest: ContestDocument,
): boolean =>
  head.formatVersion === REPLAY_FORMAT_VERSION &&
  isReplayFinal(head.builtAt, contest.endTime);

@Injectable()
export class ReplayService {
  private readonly logger = new Logger(ReplayService.name);

  constructor(
    private readonly viewers: ContestViewerService,
    private readonly replays: ReplaysRepository,
    private readonly rankingUsers: RankingUsersRepository,
    private readonly problems: ProblemsRepository,
    private readonly rateLimit: RateLimitService,
    @InjectJob(contestJobs.replay)
    private readonly replayJobs: JobProducer<ContestReplayJob>,
  ) {}

  /** The gate runs before anything is read or queued. No servable head answers `building` after queueing at most one build. Every refusal carries `issues[].code`. */
  read(
    principal: Principal | null,
    key: string,
    request: ChunkRequest,
    now = new Date(),
  ): Promise<ReplayResponse> {
    return withCodedRefusals(async () => {
      const contest = await this.viewers.visibleContest(principal, key);
      assertReplayReadable(principal, contest, now);
      const head = await this.replays.findHead(contest._id);
      if (!head || !isServable(head, contest))
        return this.building(contest, now);
      return this.chunkResponse(contest, head, request);
    });
  }

  /** Ended contests only (the worker builds nothing earlier); waits for the settle time when the end is recent. The editor's budget is given back when nothing was queued (a build that has not started yet will read current data) or the queue failed (503 `replay_unavailable`). */
  rebuild(
    principal: Principal,
    key: string,
    now = new Date(),
  ): Promise<QueuedResponse> {
    return withCodedRefusals(async () => {
      const contest = await this.viewers.editableContest(principal, key);
      assertEnded(contest, now);
      const refund = await this.reserveRebuild(contest, principal);
      const outcome = await this.requestRebuild(contest, now).catch(
        async (error: unknown) => {
          await refund().catch(() => undefined);
          throw error;
        },
      );
      if (outcome === 'coalesced') await refund();
      return { queued: true };
    });
  }

  /** The editor's 429 passes; Redis down is a 503, not a bare 500. */
  private async reserveRebuild(
    contest: ContestDocument,
    principal: Principal,
  ): Promise<() => Promise<void>> {
    try {
      return await withinTimeout(
        this.rateLimit.reserve(
          [`replay-rebuild:${contest._id}:${principal.userId}`],
          REPLAY_REBUILD_LIMIT,
          REPLAY_REBUILD_WINDOW_SECONDS,
        ),
        ENQUEUE_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw this.unavailable(contest._id, error);
    }
  }

  private unavailable(contestId: string, error: unknown): AppError {
    this.logger.error(
      `Replay of contest ${contestId} not enqueued: ${(error as Error).message}`,
    );
    return replayRefusal(
      503,
      'replay_unavailable',
      'The replay cannot be rebuilt right now; try again later',
    );
  }

  private async requestRebuild(
    contest: ContestDocument,
    now: Date,
  ): Promise<ReplayRequestOutcome> {
    try {
      return await withinTimeout(
        requestReplayBuild(this.replayJobs, contest._id, {
          delayMs: replayDelayMs(contest.endTime, now),
        }),
        ENQUEUE_TIMEOUT_MS,
      );
    } catch (error) {
      throw this.unavailable(contest._id, error);
    }
  }

  private async chunkResponse(
    contest: ContestDocument,
    head: StoredReplayHead,
    request: ChunkRequest,
  ): Promise<ReplayResponse> {
    const { chunk } = request;
    if (chunk > 0) this.assertSameBuild(head, request.build);
    if (chunk >= head.chunkCount)
      throw replayRefusal(
        404,
        'replay_chunk_not_found',
        'No such replay chunk',
      );
    const events = await this.replays.findChunk(
      contest._id,
      head.buildId,
      chunk,
    );
    if (!events) throw replayChanged();
    const first =
      chunk === 0 ? await this.firstChunkParts(contest, head) : null;
    return {
      state: 'ready',
      buildId: head.buildId,
      builtAt: head.builtAt.toISOString(),
      chunk,
      chunkCount: head.chunkCount,
      participants: first?.participants ?? null,
      problems: first?.problems ?? null,
      ghosts: first?.ghosts ?? null,
      events,
    };
  }

  /** Participant and problem indexes are positions in chunk 0's lists, so a chunk of another build would put events on the wrong rows. */
  private assertSameBuild(
    head: StoredReplayHead,
    build: string | undefined,
  ): void {
    if (build === undefined)
      throw replayRefusal(
        400,
        'replay_build_required',
        'Send the buildId that chunk 0 returned as build',
      );
    if (build !== head.buildId) throw replayChanged();
  }

  private async building(
    contest: ContestDocument,
    now: Date,
  ): Promise<ReplayResponse> {
    if (await this.hasFailedLately(contest._id, now)) throw notReady();
    if (!(await this.mayEnqueue(contest._id))) return BUILDING;
    const isQueued = await notifyReplayBuild(this.replayJobs, contest._id, {
      ifRunning: 'skip',
      delayMs: replayDelayMs(contest.endTime, now),
    });
    if (!isQueued) throw notReady();
    return BUILDING;
  }

  /** A build that waits or runs again after the failure (an editor asked for it) counts as building. */
  private async hasFailedLately(
    contestId: string,
    now: Date,
  ): Promise<boolean> {
    try {
      return await withinTimeout(
        this.failedLately(contestId, now),
        ENQUEUE_TIMEOUT_MS,
      );
    } catch (error) {
      this.logger.error(
        `Replay jobs of contest ${contestId} not read: ${(error as Error).message}`,
      );
      throw notReady();
    }
  }

  private async failedLately(contestId: string, now: Date): Promise<boolean> {
    const since = now.getTime() - FAILED_BUILD_PAUSE_MS;
    const failed = (await this.replayJobs.jobs(['failed'])).some(
      (job) =>
        job.data.contestId === contestId && (job.finishedOn ?? 0) > since,
    );
    return (
      failed &&
      (await contestActionState(this.replayJobs, contestId)) === 'idle'
    );
  }

  /** Redis down counts as "no": the caller then answers 404 `replay_not_ready`, never a bare 500. */
  private async mayEnqueue(contestId: string): Promise<boolean> {
    try {
      const hits = await withinTimeout(
        this.rateLimit.hit(
          `replay-lazy:${contestId}`,
          LAZY_BUILD_WINDOW_SECONDS,
        ),
        ENQUEUE_TIMEOUT_MS,
      );
      return hits === 1;
    } catch (error) {
      this.logger.error(
        `Replay of contest ${contestId} not enqueued: ${(error as Error).message}`,
      );
      throw notReady();
    }
  }

  private async firstChunkParts(
    contest: ContestDocument,
    head: StoredReplayHead,
  ) {
    const users = await this.rankingUsers.rankingUsersOf(
      unique(head.participants.map((row) => row.userId)),
    );
    const codes = new Map(
      (
        await this.problems.findSummaries(
          head.problems.map((row) => row.problemId),
        )
      ).map((problem) => [String(problem._id), problem.code]),
    );
    return {
      participants: head.participants.map((row) => ({
        participationId: row.participationId,
        user: {
          id: row.userId,
          username: users.get(row.userId)?.username ?? '',
          rating: users.get(row.userId)?.rating ?? null,
          organization: users.get(row.userId)?.organization ?? null,
        },
      })),
      problems: head.problems.map((row, index) => ({
        problemId: row.problemId,
        code: codes.get(row.problemId) ?? row.problemId,
        label: problemLabel(index, contest.labelStyle),
        points: row.points,
      })),
      ghosts: await this.ghostsOf(contest._id, head),
    };
  }

  /** The worker scored the ghosts into their own stream; this only groups the events by ghost position. */
  private async ghostsOf(
    contestId: string,
    head: StoredReplayHead,
  ): Promise<ReplayGhostResponse[]> {
    const stored = await this.replays.findGhostEvents(
      contestId,
      head.buildId,
      head.ghostChunkCount,
    );
    if (!stored) throw replayChanged();
    const eventsOf: ReplayEvent[][] = head.ghosts.map(() => []);
    for (const event of stored) eventsOf[event[1]]?.push(event);
    return head.ghosts.map((ghost, index) => ({
      ...ghost,
      events: eventsOf[index],
    }));
  }
}
