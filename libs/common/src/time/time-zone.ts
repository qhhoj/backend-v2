/**
 * Queries and cache keys use the canonical ICU ID, because Mongo's
 * `$dateToString` is case-sensitive. Returns null for offsets and unknown
 * names.
 */
export function canonicalTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value))
    return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const isTimeZone = (value: unknown): value is string =>
  canonicalTimeZone(value) !== null;

const FIELDS = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
} as const;

/** The instant the zone's calendar day of `now` began; two passes settle a day on which the offset changes. */
export function startOfDayIn(timeZone: string, now: Date): Date {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, ...FIELDS });
  const fieldsAt = (instant: Date): Record<string, number> =>
    Object.fromEntries(
      format
        .formatToParts(instant)
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    );
  const offsetAt = (instant: Date): number => {
    const { year, month, day, hour, minute, second } = fieldsAt(instant);
    return (
      Date.UTC(year, month - 1, day, hour, minute, second) -
      Math.floor(instant.getTime() / 1000) * 1000
    );
  };
  const { year, month, day } = fieldsAt(now);
  const midnight = Date.UTC(year, month - 1, day);
  const firstGuess = midnight - offsetAt(new Date(midnight));
  return new Date(midnight - offsetAt(new Date(firstGuess)));
}

/** `YYYY-MM` of the zone's calendar month that contains `now`: the quota month key. */
export function monthKeyIn(timeZone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const field = (type: string) =>
    parts.find((part) => part.type === type)!.value;
  return `${field('year')}-${field('month')}`;
}
