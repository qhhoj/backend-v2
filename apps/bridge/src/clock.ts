import type { AssignmentRef } from '@libs/judge-proto';

/** Runs `fire` after `ms`, unless the returned cancel is called first. */
export interface Clock<Owner> {
  arm(owner: Owner, ms: number, fire: () => void): () => void;
}

/** Whose handshake deadline: a socket's until a session authenticates on it, or a judge session's until its Hello. */
export type HandshakeOwner = { peer: string } | { judge: string };

/** The accept window of one Assign. */
export type AcceptClock = Clock<AssignmentRef>;
/** The resume grace of one lost judge's run. */
export type GraceClock = Clock<AssignmentRef>;
export type HandshakeClock = Clock<HandshakeOwner>;

/** Three tokens, so the conformance runner can drive each wait on its own. */
export const ACCEPT_CLOCK = Symbol('ACCEPT_CLOCK');
export const GRACE_CLOCK = Symbol('GRACE_CLOCK');
export const HANDSHAKE_CLOCK = Symbol('HANDSHAKE_CLOCK');

export const TIMER_CLOCK: Clock<unknown> = {
  arm: (_owner, ms, fire) => {
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  },
};
