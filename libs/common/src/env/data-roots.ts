import { isInsideReal } from '../storage/paths';
import type { DataRootsConfig } from './config-parts';

/** Unset roots (null) are never inside anything. */
function isSetAndInside(child: string | null, parent: string | null): boolean {
  return !!child && !!parent && isInsideReal(parent, child);
}

/** nginx serves MEDIA_ROOT to everyone: every other root lies outside it. */
export function checkDataRoots({
  mediaRoot,
  problemDataRoot,
  pdfCacheRoot,
  contestDataRoot,
  userDataRoot,
}: DataRootsConfig): string[] {
  const rules: [violated: boolean, problem: string][] = [
    [
      isSetAndInside(problemDataRoot, mediaRoot),
      'PROBLEM_DATA_ROOT must not be inside MEDIA_ROOT',
    ],
    [
      isSetAndInside(pdfCacheRoot, mediaRoot),
      'PDF_CACHE_ROOT must not be inside MEDIA_ROOT',
    ],
    [
      isSetAndInside(contestDataRoot, mediaRoot),
      'CONTEST_DATA_ROOT must not be inside MEDIA_ROOT',
    ],
    [
      isSetAndInside(userDataRoot, mediaRoot),
      'USER_DATA_ROOT must not be inside MEDIA_ROOT',
    ],
    [
      isSetAndInside(userDataRoot, contestDataRoot) ||
        isSetAndInside(contestDataRoot, userDataRoot),
      'USER_DATA_ROOT and CONTEST_DATA_ROOT must be separate directories',
    ],
  ];
  return rules.filter(([violated]) => violated).map(([, problem]) => problem);
}
