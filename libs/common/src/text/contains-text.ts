import { unique } from '../collections/unique';
import { escapeRegExp } from './escape-regexp';

/** Every form of the letters that Vietnamese writes with marks, by plain letter. */
const VIETNAMESE_FORMS = new Map([
  ['a', 'àáạảãâầấậẩẫăằắặẳẵ'],
  ['d', 'đ'],
  ['e', 'èéẹẻẽêềếệểễ'],
  ['i', 'ìíịỉĩ'],
  ['o', 'òóọỏõôồốộổỗơờớợởỡ'],
  ['u', 'ùúụủũưừứựửữ'],
  ['y', 'ỳýỵỷỹ'],
]);

/**
 * A mark stored as a character of its own, after the letter. The range holds
 * the real characters, because MongoDB refuses `\u` in a pattern.
 */
const MARK = '[\u0300-\u036f]';
const EVERY_MARK = new RegExp(MARK, 'g');

/** `Ế` becomes `e` and `Đ` becomes `d`; the last NFC mends letters of other scripts (Hangul). */
const plainLetter = (letter: string): string =>
  letter
    .normalize('NFD')
    .replace(EVERY_MARK, '')
    .normalize('NFC')
    .toLowerCase()
    .replace('đ', 'd');

/** Matches the letter, its plain form and, in Vietnamese, every other form of it. */
const letterPattern = (letter: string): string => {
  const plain = plainLetter(letter);
  const forms = [letter, plain, ...(VIETNAMESE_FORMS.get(plain) ?? '')];
  return `[${unique(forms).map(escapeRegExp).join('')}]${MARK}*`;
};

/**
 * Matches a field that contains `text`, whatever the case and the Vietnamese
 * marks of both: `xep` finds `Xếp`, `d` finds `đ`. No character of `text` acts
 * as a pattern. Every text search in a list uses this.
 */
export function containsText(text: string): RegExp {
  // A mark without a letter goes: a row of them could match in countless ways.
  const letters = text.normalize('NFC').replace(EVERY_MARK, '');
  return new RegExp([...letters].map(letterPattern).join(''), 'iu');
}
