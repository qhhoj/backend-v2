import type { SimilarityTokenizerName } from '@libs/database';

export interface SimilarityFamily {
  /** Stored on the run's groups and pairs; one family covers every judge language that maps to it. */
  name: string;
  /** Dolos language the engine tokenizes with (`char` is its character tokenizer). */
  language: string;
  tokenizer: SimilarityTokenizerName;
  kgramLength: number;
  kgramsInWindow: number;
  /** Applied to every source before it is sent; must keep the number of lines. */
  prepare(source: string): string;
}

const syntax = (language: string): SimilarityFamily => ({
  name: language,
  language,
  tokenizer: 'syntax',
  kgramLength: 23,
  kgramsInWindow: 17,
  prepare: (source) => source,
});

/** Pascal comment delimiters; a `//` comment ends before its newline. */
const PASCAL_COMMENTS = [
  ['{', '}'],
  ['(*', '*)'],
  ['//', '\n'],
] as const;

/**
 * End of the comment at `index`, or -1. `unclosed` remembers openers without a
 * closer, so each closer is searched at most once per comment.
 */
function commentEnd(
  source: string,
  index: number,
  unclosed: Set<string>,
): number {
  for (const [opener, closer] of PASCAL_COMMENTS) {
    if (unclosed.has(opener) || !source.startsWith(opener, index)) continue;
    const close = source.indexOf(closer, index + opener.length);
    if (close !== -1) return opener === '//' ? close : close + closer.length;
    if (opener === '//') return source.length;
    unclosed.add(opener);
  }
  return -1;
}

/** One left-to-right scan: each comment becomes nothing but its newlines. */
function blankPascalComments(source: string): string {
  const unclosed = new Set<string>();
  let blanked = '';
  let copiedTo = 0;
  for (let index = 0; index < source.length; index++) {
    const end = commentEnd(source, index, unclosed);
    if (end === -1) continue;
    blanked +=
      source.slice(copiedTo, index) +
      source.slice(index, end).replace(/[^\n]/g, '');
    copiedTo = end;
    index = end - 1;
  }
  return blanked + source.slice(copiedTo);
}

/**
 * Pascal ignores case and extra blanks. Braces in strings are also stripped as
 * comments, which only lowers similarity.
 */
export const preparePascal = (source: string): string =>
  blankPascalComments(source)
    .toLowerCase()
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');

/**
 * Dolos bundles no Pascal grammar: characters are the tokens, so a copy with
 * renamed identifiers scores lower than in the syntax families.
 */
const PASCAL: SimilarityFamily = {
  name: 'pascal',
  language: 'char',
  tokenizer: 'text',
  kgramLength: 40,
  kgramsInWindow: 17,
  prepare: preparePascal,
};

/** C is parsed with the C++ grammar so C pasted as C++ (and back) is still found: the two form one family. */
const C_AND_CPP = syntax('cpp');

const PYTHON = syntax('python');
const JAVASCRIPT = syntax('javascript');

/**
 * Keyed by lower-cased `Language.commonName`. A language not listed is skipped
 * and named in the run summary.
 */
const FAMILIES = new Map<string, SimilarityFamily>([
  ['c', C_AND_CPP],
  ['c++', C_AND_CPP],
  ['java', syntax('java')],
  ['python', PYTHON],
  ['pypy', PYTHON],
  ['js', JAVASCRIPT],
  ['javascript', JAVASCRIPT],
  ['c#', syntax('c-sharp')],
  ['go', syntax('go')],
  ['rust', syntax('rust')],
  ['php', syntax('php')],
  ['ocaml', syntax('ocaml')],
  ['scala', syntax('scala')],
  ['pascal', PASCAL],
]);

export const familyOf = (commonName: string): SimilarityFamily | null =>
  FAMILIES.get(commonName.toLowerCase()) ?? null;
