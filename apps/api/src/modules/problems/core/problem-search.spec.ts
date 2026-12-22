import { containsText } from '@libs/common';
import type { Problem } from '@libs/database';
import {
  isEditorialPublished,
  searchFilter,
  substringFilter,
} from './problem-search';

describe('substringFilter', () => {
  it('looks for the whole text in the code and in every title', () => {
    const pattern = containsText('luc giac');
    expect(substringFilter('luc giac')).toEqual({
      $or: [
        { code: pattern },
        { name: pattern },
        { 'translations.name': pattern },
      ],
    });
  });
});

describe('searchFilter', () => {
  it('looks for every word by itself', () => {
    expect(searchFilter(' luc  giac ')).toEqual({
      $and: [substringFilter('luc'), substringFilter('giac')],
    });
  });
  it('filters nothing when the search is blank', () => {
    expect(searchFilter('  ')).toEqual({});
  });
  it('caps the number of words', () => {
    expect(searchFilter('a b c d e f g h i j').$and).toHaveLength(8);
  });
});

describe('isEditorialPublished', () => {
  const solution = (isPublic: boolean, publishOn: Date) =>
    ({ isPublic, publishOn }) as Problem['solution'];
  it('needs a public editorial whose publish time has passed', () => {
    expect(isEditorialPublished(null)).toBe(false);
    expect(isEditorialPublished(solution(false, new Date(0)))).toBe(false);
    expect(
      isEditorialPublished(solution(true, new Date(Date.now() + 1e6))),
    ).toBe(false);
    expect(isEditorialPublished(solution(true, new Date(0)))).toBe(true);
  });
});
