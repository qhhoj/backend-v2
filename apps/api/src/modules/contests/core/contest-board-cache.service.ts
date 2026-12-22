import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '@libs/common';
import { rankingPurgeKey } from '@libs/contests';

/** KEYS: the purge mark, the cache key; ARGV: the mark read before the build, the value, its seconds. */
const STORE_UNLESS_PURGED = `
if (redis.call('GET', KEYS[1]) or '') == ARGV[1] then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
end
`;

export interface CachedBuild<Value> {
  value: Value;
  seconds: number;
}

/** What `purgeRankingCache` drops, read through Redis: a build that a purge overtook is not stored. */
@Injectable()
export class ContestBoardCacheService {
  private readonly builds = new Map<string, Promise<unknown>>();

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Concurrent misses share one build, but only callers that saw the same purge mark. */
  async read<Value>(
    contestId: string,
    cacheKey: string,
    build: () => Promise<CachedBuild<Value>>,
  ): Promise<Value> {
    const purgeKey = rankingPurgeKey(contestId);
    const [mark, hit] = await this.redis.mget(purgeKey, cacheKey);
    if (hit) return JSON.parse(hit) as Value;
    const buildKey = `${cacheKey}:${mark ?? ''}`;
    const running = this.builds.get(buildKey);
    if (running) return running as Promise<Value>;
    const run = async (): Promise<Value> => {
      const { value, seconds } = await build();
      await this.redis.eval(
        STORE_UNLESS_PURGED,
        2,
        purgeKey,
        cacheKey,
        mark ?? '',
        JSON.stringify(value),
        seconds,
      );
      return value;
    };
    const building = run().finally(() => this.builds.delete(buildKey));
    this.builds.set(buildKey, building);
    return building;
  }
}
