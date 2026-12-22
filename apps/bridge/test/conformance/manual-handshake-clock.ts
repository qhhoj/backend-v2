import type { HandshakeClock, HandshakeOwner } from '../../src/clock';

/**
 * No deadline ends on its own. A Hello deadline ends only when the transcript
 * expects DEADLINE_EXCEEDED, so a slow key check cannot drop the socket.
 */
export class ManualHandshakeClock implements HandshakeClock {
  /** By judge name: the newest session's Hello deadline. */
  private readonly hello = new Map<string, () => void>();

  arm(owner: HandshakeOwner, _ms: number, fire: () => void): () => void {
    if (!('judge' in owner)) return () => undefined;
    this.hello.set(owner.judge, fire);
    return () => {
      if (this.hello.get(owner.judge) === fire) this.hello.delete(owner.judge);
    };
  }

  /** Whether a session of `judge` waits for its Hello. */
  awaitsHello(judge: string): boolean {
    return this.hello.has(judge);
  }

  /** Ends `judge`'s Hello wait now if one is armed. */
  expireHello(judge: string): void {
    const fire = this.hello.get(judge);
    if (!fire) return;
    this.hello.delete(judge);
    fire();
  }
}
