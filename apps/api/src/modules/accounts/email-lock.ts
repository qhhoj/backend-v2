import { withRedisLock } from '@libs/common';
import type Redis from 'ioredis';

/**
 * E-mails are not uniquely indexed, so every path that claims an address takes
 * this lock. It is renewed, because a password hash can wait longer than the
 * expiry.
 */
const EMAIL_LOCK_SECONDS = 30;

export const withEmailLock = <Result>(
  redis: Redis,
  email: string,
  busyMessage: string,
  work: () => Promise<Result>,
): Promise<Result> =>
  withRedisLock(
    redis,
    {
      key: `register-lock:email:${email.toLowerCase()}`,
      ttlSeconds: EMAIL_LOCK_SECONDS,
      busyMessage,
      renew: true,
    },
    work,
  );
