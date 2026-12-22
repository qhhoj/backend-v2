import { AppError } from '@libs/common';
import type { SettingValue } from '@libs/settings';

type OfficialModeKey = 'contest.officialMode' | 'contest.officialModeEndsAt';

/** What the helpers read; `SettingsService` and the unit-test `FakeSettings` both fit. */
export interface OfficialModeSettings {
  get<Key extends OfficialModeKey>(key: Key): SettingValue<Key>;
}

/**
 * Official mode ends by itself at its end time, in case staff forget to switch
 * it off. Only this file reads the two settings, and a test enforces that.
 */
export function isOfficialModeActive(
  settings: OfficialModeSettings,
  now: Date = new Date(),
): boolean {
  if (!settings.get('contest.officialMode')) return false;
  const endsAt = settings.get('contest.officialModeEndsAt');
  return endsAt === '' || now.getTime() < new Date(endsAt).getTime();
}

/**
 * The end time that the client counts down to. It is null when the mode is off
 * or has no end time.
 */
export function officialModeEndsAt(
  settings: OfficialModeSettings,
  now: Date = new Date(),
): string | null {
  if (!isOfficialModeActive(settings, now)) return null;
  return settings.get('contest.officialModeEndsAt') || null;
}

/**
 * Public text (about, blog, comments), identity (name, badge, organization
 * order) and organization membership are locked for everyone but superusers
 * while the mode is active. Tickets stay open.
 */
export function officialModeLocks(
  settings: OfficialModeSettings,
  viewer: { isSuperuser: boolean } | null,
  now: Date = new Date(),
): boolean {
  return isOfficialModeActive(settings, now) && !viewer?.isSuperuser;
}

/** The refusal of the locks added by feature 15 (the older locks keep their own `forbidden` answers). */
export function assertNotLockedByOfficialMode(
  settings: OfficialModeSettings,
  viewer: { isSuperuser: boolean },
  now: Date = new Date(),
): void {
  if (!officialModeLocks(settings, viewer, now)) return;
  const message = 'This is locked during the official contest';
  throw new AppError(
    'locked_in_official_contest',
    403,
    message,
    undefined,
    undefined,
    {
      issues: [
        { field: 'officialMode', code: 'locked_in_official_contest', message },
      ],
    },
  );
}
