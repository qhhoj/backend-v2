import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import {
  keepLockAlive,
  newLockToken,
  releaseLock,
  tryLock,
} from './redis-lock';

const logger = new Logger('RedisCoalesce');

/**
 * A crashed owner keeps the key this long. A live owner keeps extending the
 * lock and the pending mark, so long work never lets a second owner in.
 */
export const COALESCE_TTL_SECONDS = 60;

/**
 * Runs `work` once at a time across processes, and once more after the last
 * call, so an older result never wins. False means another owner holds it and
 * may still die.
 */
export async function runCoalesced(
  redis: Redis,
  key: string,
  work: () => Promise<void>,
  ttlSeconds = COALESCE_TTL_SECONDS,
): Promise<boolean> {
  const dirtyKey = `${key}:dirty`;
  const lockKey = `${key}:lock`;
  const token = newLockToken();
  const markDirty = () => redis.set(dirtyKey, '1', 'EX', ttlSeconds);
  await markDirty();
  let isOwner = false;
  while (await tryLock(redis, lockKey, token, ttlSeconds)) {
    isOwner = true;
    // A visitor's mark must not expire while the owner still runs.
    const stopHeartbeat = keepLockAlive(
      redis,
      [lockKey, dirtyKey],
      token,
      ttlSeconds,
    );
    try {
      while ((await redis.getdel(dirtyKey)) !== null) await work();
    } catch (error) {
      await markDirty().catch((failure: unknown) =>
        logger.error(
          `Mark ${dirtyKey} restore failed: ${(failure as Error).message}`,
        ),
      );
      throw error;
    } finally {
      stopHeartbeat();
      await releaseLock(redis, lockKey, token);
    }
    // A caller that marked the key after the last check saw the lock held and left: run for it.
    if (!(await redis.exists(dirtyKey))) return true;
  }
  return isOwner;
}
