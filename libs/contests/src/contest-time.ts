import type { ContestFormatName } from '@libs/database';
import { MINUTE_MS, SECOND_MS } from '@libs/common';

export const LIVE = 0;
export const SPECTATE = -1;
/** Only these formats freeze their board. */
export const FREEZE_FORMATS: readonly ContestFormatName[] = ['icpc', 'vnoj'];

export interface ContestTimes {
  startTime: Date;
  endTime: Date;
  /** Seconds from joining; null: the whole window. */
  timeLimit: number | null;
  frozenLastMinutes: number;
  formatName: ContestFormatName;
}
export type FreezeTimes = Pick<
  ContestTimes,
  'endTime' | 'frozenLastMinutes' | 'formatName'
>;
export interface ParticipationTimes {
  realStart: Date;
  virtual: number;
  isRegistered: boolean;
}
export const CONTEST_PHASES = ['upcoming', 'running', 'ended'] as const;
export type ContestPhase = (typeof CONTEST_PHASES)[number];

const plus = (date: Date, milliseconds: number) =>
  new Date(date.getTime() + milliseconds);

export const contestPhase = (
  contest: Pick<ContestTimes, 'startTime' | 'endTime'>,
  now: Date,
): ContestPhase =>
  now < contest.startTime
    ? 'upcoming'
    : now > contest.endTime
      ? 'ended'
      : 'running';

/**
 * Registrations not yet joined count from the contest start, as do live and
 * spectating rows without a time limit. Other rows count from the join.
 */
export const participationStart = (
  contest: ContestTimes,
  participation: ParticipationTimes,
): Date =>
  participation.isRegistered ||
  (contest.timeLimit === null && participation.virtual <= LIVE)
    ? contest.startTime
    : participation.realStart;

export function participationEnd(
  contest: ContestTimes,
  participation: ParticipationTimes,
): Date {
  if (participation.virtual === SPECTATE || participation.isRegistered)
    return contest.endTime;
  if (participation.virtual > LIVE)
    return plus(
      participation.realStart,
      contest.timeLimit !== null
        ? contest.timeLimit * SECOND_MS
        : contest.endTime.getTime() - contest.startTime.getTime(),
    );
  if (contest.timeLimit === null) return contest.endTime;
  const limited = plus(participation.realStart, contest.timeLimit * SECOND_MS);
  return limited < contest.endTime ? limited : contest.endTime;
}

export const hasParticipationEnded = (
  contest: ContestTimes,
  participation: ParticipationTimes,
  now: Date,
): boolean => participationEnd(contest, participation) < now;

/**
 * An absolute time, also for virtual rows. Null when the board never freezes.
 */
export const frozenTime = (contest: FreezeTimes): Date | null =>
  FREEZE_FORMATS.includes(contest.formatName) && contest.frozenLastMinutes > 0
    ? plus(contest.endTime, -contest.frozenLastMinutes * MINUTE_MS)
    : null;

/**
 * The board stays frozen after the end until an editor sets the freeze to 0.
 */
export const isFrozen = (contest: FreezeTimes, now: Date): boolean => {
  const from = frozenTime(contest);
  return from !== null && now >= from;
};

/** Frozen for this viewer: editors always see the live board. */
export const isFrozenFor = (
  contest: FreezeTimes,
  now: Date,
  canEdit: boolean,
): boolean => isFrozen(contest, now) && !canEdit;

export interface RegistrationWindow {
  registrationStart: Date | null;
  registrationEnd: Date | null;
}

export const requiresRegistration = (window: RegistrationWindow): boolean =>
  window.registrationStart !== null || window.registrationEnd !== null;

/** Both bounds are inclusive. */
export const isRegistrationOpen = (
  window: RegistrationWindow,
  now: Date,
): boolean =>
  requiresRegistration(window) &&
  (window.registrationStart === null || now >= window.registrationStart) &&
  (window.registrationEnd === null || now <= window.registrationEnd);

export const LIVE_STATUSES = [
  'registered',
  'participating',
  'finished',
] as const;
/** Where the viewer's live participation stands: registered and not joined, inside its window, or past its end. */
export type LiveStatus = (typeof LIVE_STATUSES)[number];

/** A registration that was never joined is `finished` once the contest ends. */
export function liveStatusOf(
  contest: ContestTimes,
  live: ParticipationTimes | null,
  now: Date,
): LiveStatus | null {
  if (live === null) return null;
  if (hasParticipationEnded(contest, live, now)) return 'finished';
  return live.isRegistered ? 'registered' : 'participating';
}
