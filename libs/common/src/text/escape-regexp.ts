/**
 * The text, matched literally when placed inside a `RegExp`. A null character
 * becomes an escape, because MongoDB refuses a pattern that holds one.
 */
export const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\0', '\\x00');
