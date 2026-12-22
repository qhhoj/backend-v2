import { containsText } from '@libs/common';
import { Problem } from '@libs/database';
import type { FilterQuery } from 'mongoose';

const PROBLEM_SORT_FIELDS = [
  'date',
  'code',
  'name',
  'points',
  'acRate',
  'userCount',
] as const;
export const PROBLEM_SORT_OPTIONS = PROBLEM_SORT_FIELDS.flatMap((field) => [
  field,
  `-${field}`,
]);
const MAX_SEARCH_WORDS = 8;

/** `q`: the code or any title contains the whole text. */
export function substringFilter(text: string): FilterQuery<Problem> {
  const pattern = containsText(text);
  return {
    $or: [
      { code: pattern },
      { name: pattern },
      { 'translations.name': pattern },
    ],
  };
}

/**
 * `search`: the code or any title contains each word (the first 8), in any
 * order. A blank search filters nothing (`{}`).
 */
export function searchFilter(search: string): FilterQuery<Problem> {
  const words = search
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_SEARCH_WORDS);
  if (words.length === 0) return {};
  return { $and: words.map((word) => substringFilter(word)) };
}

/** In-memory twin of `publicEditorialFilter`. */
export const isEditorialPublished = (solution: Problem['solution']): boolean =>
  solution !== null && solution.isPublic && solution.publishOn <= new Date();

export const publicEditorialFilter = (): FilterQuery<Problem> => ({
  'solution.isPublic': true,
  'solution.publishOn': { $lte: new Date() },
});

export function listSort(sort: string): Record<string, 1 | -1> {
  const descending = sort.startsWith('-');
  return {
    [descending ? sort.slice(1) : sort]: descending ? -1 : 1,
    _id: 1,
  };
}
