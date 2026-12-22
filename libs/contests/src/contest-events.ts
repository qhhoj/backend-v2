import { isUuid, jsonObjectOf } from '@libs/database';

/**
 * Redis pub/sub, best effort: the api publishes, every api process fans out to
 * contest streams. Ids only; the page reads the content.
 */
export const CONTEST_EVENTS_CHANNEL = 'contest-events';
export interface ContestEvent {
  type: 'announcement';
  contestId: string;
  announcementId: string;
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && isUuid(value);

export function parseContestEvent(raw: string): ContestEvent | null {
  const value = jsonObjectOf(raw);
  if (!value) return null;
  const { type, contestId, announcementId } = value;
  return type === 'announcement' && isId(contestId) && isId(announcementId)
    ? { type, contestId, announcementId }
    : null;
}
