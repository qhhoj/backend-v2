import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInside } from '@libs/common';

const realpathOrNull = (path: string) => realpath(path).catch(() => null);

/**
 * Only existing `file:` resources that really live in (symlinks resolved) or
 * are one of `allowedPaths` may load: no network, no other local file.
 */
export async function isAllowedRequest(
  url: string,
  allowedPaths: string[],
): Promise<boolean> {
  let requested: string | null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    requested = await realpathOrNull(fileURLToPath(parsed));
  } catch {
    return false;
  }
  if (requested === null) return false;
  for (const allowedPath of allowedPaths) {
    const real = await realpathOrNull(allowedPath);
    if (real !== null && isInside(real, requested)) return true;
  }
  return false;
}

/**
 * The only `MEDIA_ROOT` folders statements may embed: `images`, and `martor`
 * for old uploads. Never add `submission_file`.
 */
const STATEMENT_MEDIA_DIRS = ['images', 'martor'];
export const statementMediaPaths = (mediaRoot: string): string[] =>
  STATEMENT_MEDIA_DIRS.map((folder) => join(mediaRoot, folder));
