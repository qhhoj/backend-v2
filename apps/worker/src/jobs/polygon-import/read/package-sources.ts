import { dataFileNamesOf } from '@libs/database';
import { SOURCE_MAX_BYTES } from '@libs/problems';
import type { XmlElement } from '@libs/problems';
import { sourceHashOf } from './local-edits';
import type { LocalSettings, SourceHashes } from './local-edits';
import type { PolygonAssets } from './polygon-assets';
import { helperHeadersOf } from './polygon-headers';
import type { HelperHeader } from './polygon-headers';
import type { PolygonPackage } from './polygon-package';

/** The checker, interactor and header sources a package ships, read once. */
export interface PackageSources {
  customChecker: Buffer | null;
  customGrader: Buffer | null;
  /** Each header's content by its name in the data directory. */
  helperHeaders: Map<string, Buffer>;
}

/** The local data files a package header must not replace: every file the problem names except its headers. */
const nonHeaderFilesOf = (local: LocalSettings | null): Set<string> =>
  new Set(
    local ? dataFileNamesOf({ ...local.state.data, helperHeaders: [] }) : [],
  );

/**
 * Headers are only for the package's checker and interactor. A sync never takes
 * a header named like another data file, so a kept local checker stays intact.
 */
const headersFor = (
  { root, pkg }: { root: XmlElement; pkg: PolygonPackage },
  assets: PolygonAssets,
  local: LocalSettings | null,
): HelperHeader[] =>
  assets.checkerSource || assets.interactorSource
    ? helperHeadersOf(root, pkg, nonHeaderFilesOf(local))
    : [];

export async function readSources(
  { root, pkg }: { root: XmlElement; pkg: PolygonPackage },
  assets: PolygonAssets,
  local: LocalSettings | null,
): Promise<PackageSources> {
  const read = (path: string | null) =>
    path ? pkg.read(path, SOURCE_MAX_BYTES) : Promise.resolve(null);
  const helperHeaders = new Map<string, Buffer>();
  for (const { path, name } of headersFor({ root, pkg }, assets, local))
    helperHeaders.set(name, await pkg.read(path, SOURCE_MAX_BYTES));
  return {
    customChecker: await read(assets.checkerSource),
    customGrader: await read(assets.interactorSource),
    helperHeaders,
  };
}

export const hashesOf = (sources: PackageSources): SourceHashes => ({
  customChecker: sourceHashOf(sources.customChecker),
  customGrader: sourceHashOf(sources.customGrader),
  helperHeaders: Object.fromEntries(
    [...sources.helperHeaders].map(([name, content]) => [
      name,
      sourceHashOf(content),
    ]),
  ),
});
