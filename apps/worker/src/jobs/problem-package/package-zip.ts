import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { ARCHIVE_MAX_BYTES } from '@libs/problems';

export interface PackageLimits {
  /** Total uncompressed bytes of all entries. */
  maxBytes: number;
  /**
   * Builds tried while a data write is under way (its marker is up for
   * milliseconds to seconds), `dataWaitMs` apart.
   */
  dataWaitAttempts: number;
  dataWaitMs: number;
}
export const DEFAULT_PACKAGE_LIMITS: PackageLimits = {
  maxBytes: ARCHIVE_MAX_BYTES,
  dataWaitAttempts: 5,
  dataWaitMs: 1000,
};
export interface PackageTuning {
  packageLimits: PackageLimits;
}

/** The package would pass the size cap; raised before any file is written. */
export class PackageTooLargeError extends Error {}

export type PackageEntry =
  | { name: string; text: string }
  | { name: string; path: string; bytes: number };

const bytesOf = (entry: PackageEntry): number =>
  'text' in entry ? Buffer.byteLength(entry.text) : entry.bytes;

/** Zip headers and rounding on top of the entries' own bytes. */
const ZIP_OVERHEAD_BYTES = 1024 * 1024;

/**
 * Fails the stream once more than `maxBytes` went through: the size summed from
 * `stat` can be outrun by a file that grows while it is streamed.
 */
const capBytes = (maxBytes: number): Transform => {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      done(
        seen > maxBytes + ZIP_OVERHEAD_BYTES
          ? new PackageTooLargeError(`package output passes ${maxBytes} bytes`)
          : null,
        chunk,
      );
    },
  });
};

/** The size is checked before any file is opened and capped again while streaming, because a
 * file can grow after its `stat`. A failed write leaves no file. */
export async function writePackageZip(
  entries: readonly PackageEntry[],
  target: { path: string; maxBytes: number },
): Promise<void> {
  const total = entries.reduce((sum, entry) => sum + bytesOf(entry), 0);
  if (total > target.maxBytes)
    throw new PackageTooLargeError(
      `package of ${total} bytes passes the ${target.maxBytes} byte cap`,
    );
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  // yazl reports a missing or changed file on the zip itself; unheard, that ends the process.
  zip.on('error', (error: Error) => output.destroy(error));
  for (const entry of entries)
    if ('text' in entry) zip.addBuffer(Buffer.from(entry.text), entry.name);
    else zip.addFile(entry.path, entry.name);
  zip.end();
  try {
    await pipeline(
      output,
      capBytes(target.maxBytes),
      createWriteStream(target.path, { flags: 'wx' }),
    );
  } catch (error) {
    await rm(target.path, { force: true });
    throw error;
  }
}
