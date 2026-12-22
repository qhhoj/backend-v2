/** Solved problems a user needs before writing a personal post. */
export const BLOG_MIN_PROBLEM_COUNT = 10;
export const BLOG_PAGE_SIZE = 10;
export const BLOG_TITLE_MAX_LENGTH = 100;

export interface PostWriter {
  isSuperuser: boolean;
  problemCount: number;
  mute: boolean;
}

/**
 * A muted user cannot write, because muting silences public text. Superusers
 * skip the solve count, staff do not. Organization posts follow the admin rule
 * instead.
 */
export const canWritePersonalPost = (writer: PostWriter): boolean =>
  !writer.mute &&
  (writer.isSuperuser || writer.problemCount >= BLOG_MIN_PROBLEM_COUNT);

export const postSlug = (source: string): string =>
  source
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128) || 'post';
