import type { User } from '@libs/database';
import { LEGACY_APPEARANCE_ACCENTS } from './appearance';
import type { AppearanceResponse } from './appearance.response';

/** Retired theme ids and their replacements. The SPA maps them the same way. */
const LEGACY_SITE_THEMES: Readonly<Record<string, string>> = {
  'clay-light': 'light',
  'glass-light': 'light',
  'clay-dark': 'dark',
  'glass-dark': 'dark',
  'glass-auto': 'auto',
};
const LEGACY_ACCENTS: Readonly<Record<string, string>> =
  LEGACY_APPEARANCE_ACCENTS;

/** A stored `siteTheme`, a retired id answered as its successor. */
export const currentSiteTheme = (siteTheme: string): string =>
  Object.hasOwn(LEGACY_SITE_THEMES, siteTheme)
    ? LEGACY_SITE_THEMES[siteTheme]
    : siteTheme;

/**
 * Replaces retired accents and drops unknown keys. It runs on write and on
 * read, because stored looks can hold the old shape.
 */
export function currentAppearance(
  look: User['appearance'],
): AppearanceResponse | null {
  if (!look) return null;
  const { accent, contrast, background } = look;
  const current = {
    accent: Object.hasOwn(LEGACY_ACCENTS, accent)
      ? LEGACY_ACCENTS[accent]
      : accent,
    contrast,
    background,
  };
  return Object.fromEntries(
    Object.entries(current).filter(([, value]) => value !== undefined),
  ) as unknown as AppearanceResponse;
}
