import { isActiveSuperuser } from '@libs/auth';
import type { Principal, UsersRepository } from '@libs/auth';
import { AppError, withRedisLock } from '@libs/common';
import type Redis from 'ioredis';
import { assertSuperuser } from './access-rules';

/** One lock for every write that grants or removes superuser power (access, roles, deactivating a superuser). */
const SUPERUSER_LOCK = {
  key: 'access-lock:superuser',
  ttlSeconds: 30,
  busyMessage: 'Another access change is being saved; try again.',
};

/**
 * Re-checks under the lock that the caller is an active superuser. `work` must
 * not demote the caller, so at least one superuser always remains.
 */
export async function asCurrentSuperuser<Result>(
  redis: Redis,
  users: UsersRepository,
  principal: Principal,
  work: () => Promise<Result>,
): Promise<Result> {
  assertSuperuser(principal);
  return withRedisLock(redis, SUPERUSER_LOCK, async () => {
    if (!isActiveSuperuser(await users.findById(principal.userId)))
      throw new AppError('forbidden', 403, 'You are no longer a superuser');
    return work();
  });
}
