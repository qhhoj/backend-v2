import { realpathSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

/** Whether `path` is `root` or below it, comparing the two as written. */
export function isInside(root: string, path: string): boolean {
  const relation = relative(root, path);
  // `..cache` is a child; only a leading `..` segment leaves the root.
  return relation.split(sep)[0] !== '..' && !isAbsolute(relation);
}

/** Follows symlinks, as nginx does. A path that does not exist yet resolves through its nearest existing parent. */
function realPathOf(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute
      ? parent
      : join(realPathOf(parent), basename(absolute));
  }
}

/** `isInside` after both paths are resolved through symlinks. */
export const isInsideReal = (root: string, path: string): boolean =>
  isInside(realPathOf(root), realPathOf(path));

/** `relativePath` under `root`, strictly below it; `label` names the root in the refusal. */
export function resolveInside(
  root: string,
  relativePath: string,
  label: string,
): string {
  const target = resolve(root, relativePath);
  if (target === root || !isInside(root, target))
    throw new Error(`Path escapes ${label}: ${relativePath}`);
  return target;
}
