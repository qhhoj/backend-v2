import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyReply } from 'fastify';

/** `X-Accel-Buffering: no` keeps nginx from holding events back. */
const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const;
/** EventSource waits this long before reconnecting. */
const RECONNECT_DELAY_MS = 3000;
/** A comment line: keeps proxies from closing an idle stream and finds dead sockets. */
export const HEARTBEAT_FRAME = ': ping\n\n';

export const sseFrame = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export interface EventStream {
  send(frame: string): void;
  close(): void;
  /** Resolves once the connection closed, whoever closed it. */
  readonly closed: Promise<void>;
}

/** How long a client may leave a write undrained before it counts as stalled. */
export const DRAIN_GRACE_MS = 2000;
/** Backlog a healthy client reaches in a burst; a client above it for the whole grace period is dropped. */
const STEADY_BACKLOG_BYTES = 16 * 1024;
/** TCP keepalive probe delay: finds a peer that vanished without closing. */
const KEEPALIVE_MS = 30_000;

/** Opens a stream on the reply; a client that falls behind is dropped, and its EventSource reconnects. */
export function openEventStream(
  reply: FastifyReply,
  maxBufferedBytes: number,
  drainGraceMs = DRAIN_GRACE_MS,
): EventStream {
  // Headers already on the reply are kept, but `onSend` is skipped: a refreshed cookie is never sent.
  reply.hijack();
  const response = reply.raw;
  const closed =
    response.destroyed || response.closed
      ? Promise.resolve()
      : new Promise<void>((resolve) => response.once('close', () => resolve()));
  let stallTimer: NodeJS.Timeout | undefined;
  const stopStallTimer = () => {
    clearTimeout(stallTimer);
    stallTimer = undefined;
  };
  // The response's queue plus the socket's write buffer; the kernel's buffers are not counted.
  const backlog = () => response.writableLength;
  const close = () => {
    stopStallTimer();
    response.destroy();
  };
  if (!response.destroyed) {
    response.on('error', close);
    response.on('drain', () => {
      if (backlog() <= STEADY_BACKLOG_BYTES) stopStallTimer();
    });
    void closed.then(stopStallTimer);
    response.socket?.setKeepAlive(true, KEEPALIVE_MS);
    response.writeHead(200, {
      ...(reply.getHeaders() as OutgoingHttpHeaders),
      ...SSE_HEADERS,
    });
    response.write(`retry: ${RECONNECT_DELAY_MS}\n\n`);
  }
  return {
    closed,
    close,
    send(frame) {
      if (response.destroyed) return;
      if (backlog() + Buffer.byteLength(frame) > maxBufferedBytes)
        return close();
      const flushed = response.write(frame);
      // Draining a little does not restart the clock; only a backlog back at the steady size stops it.
      if ((!flushed || backlog() > STEADY_BACKLOG_BYTES) && !stallTimer)
        stallTimer = setTimeout(close, drainGraceMs);
    },
  };
}
