import { hasControlCharacter } from '@libs/common';
import { FLATPAGE_URL_MAX_LENGTH } from '@libs/database';

export { FLATPAGE_URL_MAX_LENGTH };

/**
 * The stored form has a leading slash and no trailing one (`/help/faq`).
 * Returns null when no page can have the URL.
 */
export function normalizeFlatpageUrl(raw: string): string | null {
  if (raw.length > FLATPAGE_URL_MAX_LENGTH || hasControlCharacter(raw))
    return null;
  const segments = raw.split('/').filter(Boolean);
  if (
    !segments.length ||
    segments.some((part) => part === '.' || part === '..')
  )
    return null;
  return `/${segments.join('/')}`;
}
