import { join, resolve } from 'node:path';
import { SAFE_SEGMENT, SUBMISSION_FILE_DIR } from '@libs/common';
import type { BridgeConfig } from '@libs/common';

/**
 * Null for a URL outside `${MEDIA_URL}/submission_file/`, such as one in rows
 * imported from the old site, or with an unsafe segment.
 */
export function submissionFilePath(
  { mediaRoot, mediaUrl }: Pick<BridgeConfig, 'mediaRoot' | 'mediaUrl'>,
  url: string,
): string | null {
  const prefix = `${mediaUrl}/${SUBMISSION_FILE_DIR}/`;
  if (!url.startsWith(prefix)) return null;
  const segments = url.slice(prefix.length).split('/');
  const unsafe = segments.some(
    (segment) => !SAFE_SEGMENT.test(segment) || segment.includes('..'),
  );
  return unsafe
    ? null
    : join(resolve(mediaRoot), SUBMISSION_FILE_DIR, ...segments);
}
