/** Counts code points, so that a surrogate pair is never cut in half. */
export const excerpt = (text: string, length: number): string =>
  Array.from(text).slice(0, length).join('');
