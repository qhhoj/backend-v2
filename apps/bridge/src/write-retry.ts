import { sleep } from '@libs/common';

/** Tries of one write (Mongo failover): 0.5 + 1 + 2 + 4 s of waits with the default timings. */
const WRITE_ATTEMPTS = 5;

/** Repeats a failed `write` with doubling waits. The write must be idempotent: a failed try may have landed. */
export async function retryWrite<Result>(
  write: () => Promise<Result>,
  {
    firstWaitMs,
    mayRetry,
    onRetry,
  }: {
    firstWaitMs: number;
    /** Asked after each failure; false gives up at once. */
    mayRetry: (error: unknown) => boolean;
    onRetry: (reason: string) => void;
  },
): Promise<Result> {
  let waitMs = firstWaitMs;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS || !mayRetry(error)) throw error;
      onRetry(
        `failed (try ${attempt}), retrying in ${waitMs} ms: ${(error as Error).message}`,
      );
      await sleep(waitMs);
      waitMs *= 2;
    }
  }
}
