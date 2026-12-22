import type Redis from 'ioredis';
import { withRedisLock } from '@libs/common';
import { MEMBER_SLOTS_LOCK_SECONDS } from './rate-limits';

/**
 * Every write that adds a member against `slots` runs under this lock, so
 * parallel writes cannot pass the cap. With `waitSeconds` 0, a held lock is a
 * 409.
 */
export function withMemberSlotsLock<Result>(
  redis: Redis,
  organizationId: string,
  work: () => Promise<Result>,
  waitSeconds = 0,
): Promise<Result> {
  return withRedisLock(
    redis,
    {
      key: `organization-members:${organizationId}`,
      ttlSeconds: MEMBER_SLOTS_LOCK_SECONDS,
      busyMessage: 'Another membership change is being made; try again',
      waitSeconds,
    },
    work,
  );
}
