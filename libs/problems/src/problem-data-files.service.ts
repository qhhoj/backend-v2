import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
} from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import type Redis from 'ioredis';
import {
  assertRealPathInside,
  conflictIssue,
  atomicWrite,
  DAY_MS,
  ENV,
  HOUR_MS,
  REDIS,
  resolveInside,
  SAFE_SEGMENT,
  withRedisLock,
} from '@libs/common';
import type { DataRootsConfig } from '@libs/common';
import { PROBLEM_CODE_PATTERN } from '@libs/database';

export const INIT_FILE = 'init.yml';
/**
 * The judge's cache key for `<code>/`: the problem's `dataVersion`, written
 * last. Dot-prefixed, so no client file (`safeName`) can take the name.
 */
export const DATA_VERSION_FILE = '.data-version';
/** judge-v2 waits while this exists: up before the first file change of a data write, down after the stamp. */
export const DATA_WRITING_MARKER = '.data-version.writing';
const IMPORTS_DIRECTORY = '.imports';
/** Dot-prefixed: `safeName` refuses leading dots, so no client file can ever be named like a staged upload. */
const UPLOAD_PREFIX = '.upload-';
/** Renewed while a write runs, so a killed process blocks the next write for at most this long. */
const DATA_WRITE_LOCK_SECONDS = 60;
const STALE_UPLOAD_MS = HOUR_MS;
/** Creating a missing problem directory: a rename holds the lock for a move and one Mongo write. */
const STAGE_DIRECTORY_LOCK_SECONDS = 10;
/**
 * The worker removes a package when its job ends; one left past a failed job's
 * retention (a day) belongs to a lost job.
 */
const STALE_IMPORT_MS = 2 * DAY_MS;

/**
 * Whether the problem a write was started for still has the code it read; run
 * under that code's data lock, where no rename can change it.
 */
export type HoldsCode = () => Promise<boolean>;

/**
 * A write on a problem renamed after it read the code must not create a
 * directory at the old code.
 */
const codeChanged = () =>
  conflictIssue(
    'code',
    'problem_renamed',
    'The problem was renamed meanwhile; reload it and try again.',
  );

/**
 * `writing` means a write's marker is up, and `unsaved` means the stamp is
 * behind, so the next save must heal it. A newer or missing stamp counts as
 * finished, and `hasTests` refuses submits without one.
 */
export type DataState = 'finished' | 'writing' | 'unsaved';

/**
 * Redis lock held for the whole of one data change of `code` (the judge's
 * marker is up meanwhile); the bridge reads it to hold a submission waiting for
 * that problem's data.
 */
export const problemDataLockKey = (code: string): string =>
  `problem-data-lock:${code}`;

/**
 * `<PROBLEM_DATA_ROOT>/<code>/` is the judge contract: init.yml, the archive
 * and the checker/grader sources, all flat single segments.
 */
@Injectable()
export class ProblemDataFilesService {
  private readonly root: string;

  constructor(
    @Inject(ENV) env: Pick<DataRootsConfig, 'problemDataRoot'>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.root = resolve(env.problemDataRoot);
  }

  /** Only real problem codes name a directory, so `.imports` and path tricks never reach one. */
  directoryOf(code: string): string {
    if (!PROBLEM_CODE_PATTERN.test(code))
      throw new Error(`Invalid problem code: ${code}`);
    return this.resolveInside(code);
  }

  /** Client names never reach the volume unsanitised: one safe segment, no `..`. */
  pathOf(code: string, name: string): string {
    return this.resolveInside(`${this.codeOf(code)}/${this.safeName(name)}`);
  }

  async exists(code: string, name?: string): Promise<boolean> {
    const path =
      name === undefined ? this.directoryOf(code) : this.pathOf(code, name);
    await assertRealPathInside(this.root, path);
    return access(path).then(
      () => true,
      () => false,
    );
  }

  writeFile(
    code: string,
    name: string,
    content: Buffer | Readable,
  ): Promise<void> {
    return atomicWrite(this.pathOf(code, name), content, this.root);
  }

  async removeFile(code: string, name: string): Promise<void> {
    const path = this.pathOf(code, name);
    await assertRealPathInside(this.root, path);
    await rm(path, { force: true });
  }

  writeInit(code: string, yamlText: string): Promise<void> {
    return this.writeFile(code, INIT_FILE, Buffer.from(yamlText, 'utf8'));
  }

  removeInit(code: string): Promise<void> {
    return this.removeFile(code, INIT_FILE);
  }

  /**
   * The order is the contract with the judges: lock, writing marker, Mongo,
   * `init.yml`, other files, version stamp. A judge waits while the marker is
   * up or the stamp is old.
   */
  withDataWrite<T>(
    code: string,
    work: () => Promise<T>,
    {
      waitSeconds = 0,
      holdsCode,
    }: { waitSeconds?: number; holdsCode?: HoldsCode } = {},
  ): Promise<T> {
    const marker = this.markerPath(code);
    return withRedisLock(
      this.redis,
      {
        key: this.lockKey(code),
        ttlSeconds: DATA_WRITE_LOCK_SECONDS,
        busyMessage:
          "Another change to this problem's data is in progress, try again",
        waitSeconds,
        renew: true,
      },
      async () => {
        await assertHoldsCode(holdsCode);
        await atomicWrite(marker, Buffer.alloc(0), this.root);
        try {
          return await work();
        } finally {
          await rm(marker, { force: true });
        }
      },
    );
  }

  /** Runs a code rename under the data locks of both codes, so no data write runs on either side. */
  withRenameLocks<T>(
    oldCode: string,
    newCode: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const lockOf = (code: string) => ({
      key: this.lockKey(code),
      ttlSeconds: DATA_WRITE_LOCK_SECONDS,
      busyMessage:
        "A change to this problem's data is in progress; rename it once that is done",
      renew: true,
    });
    return withRedisLock(this.redis, lockOf(oldCode), () =>
      withRedisLock(this.redis, lockOf(newCode), work),
    );
  }

  /** The last step of a data write (see `withDataWrite`); never lowers the stamp. */
  async writeDataVersion(code: string, version: number): Promise<void> {
    const current = await this.readDataVersion(code);
    if (current !== null && current >= version) return;
    await atomicWrite(
      this.dataVersionPath(code),
      Buffer.from(`${version}\n`, 'utf8'),
      this.root,
    );
  }

  /**
   * The stamped version, or null when the directory has none (no save ever
   * finished there) or the stamp is not a number.
   */
  async readDataVersion(code: string): Promise<number | null> {
    const path = this.dataVersionPath(code);
    await assertRealPathInside(this.root, path);
    try {
      const version = Number((await readFile(path, 'utf8')).trim());
      return Number.isSafeInteger(version) ? version : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Whether a judge can grade `code`'s data: an `init.yml` and a data-version stamp (a finished save). */
  async hasTests(code: string): Promise<boolean> {
    return (
      (await this.exists(code, INIT_FILE)) &&
      (await this.readDataVersion(code)) !== null
    );
  }

  /** See `DataState`; `dataVersion` is the problem's as Mongo holds it. */
  async dataState(code: string, dataVersion: number): Promise<DataState> {
    const marker = this.markerPath(code);
    await assertRealPathInside(this.root, marker);
    const isWriting = await access(marker).then(
      () => true,
      () => false,
    );
    if (isWriting) return 'writing';
    const stamp = await this.readDataVersion(code);
    return stamp !== null && stamp < dataVersion ? 'unsaved' : 'finished';
  }

  private lockKey(code: string): string {
    return problemDataLockKey(code);
  }

  private markerPath(code: string): string {
    return this.resolveInside(`${this.codeOf(code)}/${DATA_WRITING_MARKER}`);
  }

  private dataVersionPath(code: string): string {
    return this.resolveInside(`${this.codeOf(code)}/${DATA_VERSION_FILE}`);
  }

  async readInit(code: string): Promise<string | null> {
    const path = this.pathOf(code, INIT_FILE);
    await assertRealPathInside(this.root, path);
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Drops a directory a failed import created for nothing; one that holds anything stays. */
  async removeDirectoryIfEmpty(code: string): Promise<void> {
    const directory = this.directoryOf(code);
    await assertRealPathInside(this.root, directory);
    await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error;
    });
  }

  /**
   * Frees a code a refused write left an empty `<code>/` at: the empty
   * directory is removed under the code's data lock; one that holds anything (a
   * stamp, data a failed rename stranded) stays.
   */
  async removeEmptyDirectory(code: string): Promise<void> {
    const found = await lstat(this.directoryOf(code)).catch(() => null);
    if (!found?.isDirectory()) return;
    await withRedisLock(
      this.redis,
      {
        key: this.lockKey(code),
        ttlSeconds: STAGE_DIRECTORY_LOCK_SECONDS,
        busyMessage:
          "Another change to this problem's data is in progress, try again",
      },
      () => this.removeDirectoryIfEmpty(code),
    );
  }

  /**
   * A symlinked directory is refused even inside the root, because the writing
   * marker would be left on the link's target.
   */
  async removeDirectory(code: string): Promise<void> {
    const directory = this.directoryOf(code);
    if ((await lstat(directory).catch(() => null))?.isSymbolicLink())
      throw new Error(`Data directory is a symlink: ${code}`);
    await this.withDataWrite(code, async () => {
      await assertRealPathInside(this.root, directory);
      await rm(directory, { recursive: true, force: true });
    });
  }

  /**
   * Bytes of the regular files directly in the problem's data directory (staged
   * `.upload-*` files and subdirectories do not count); 0 when the directory is
   * missing.
   */
  async bytesOf(code: string): Promise<number> {
    const directory = this.directoryOf(code);
    await assertRealPathInside(this.root, directory);
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    const sizes = await Promise.all(
      entries
        .filter(
          (entry) => entry.isFile() && !entry.name.startsWith(UPLOAD_PREFIX),
        )
        .map(
          async (entry) => (await lstat(resolve(directory, entry.name))).size,
        ),
    );
    return sizes.reduce((total, size) => total + size, 0);
  }

  /**
   * Call inside `withRenameLocks`. The target is reserved first, so that two
   * directories never merge. A leftover writing marker comes from a dead
   * process and is dropped.
   */
  async rename(oldCode: string, newCode: string): Promise<void> {
    const oldDirectory = this.directoryOf(oldCode);
    const newDirectory = this.directoryOf(newCode);
    await mkdir(this.root, { recursive: true });
    await assertRealPathInside(this.root, oldDirectory);
    try {
      await mkdir(newDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error(`Data directory already exists: ${newCode}`);
      throw error;
    }
    try {
      await rename(oldDirectory, newDirectory);
    } catch (error) {
      await rmdir(newDirectory);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return;
    }
    await rm(this.markerPath(newCode), { force: true });
  }

  /**
   * A temporary path inside the problem directory, for uploads that are not yet
   * validated.
   */
  async stageUpload(code: string, holdsCode?: HoldsCode): Promise<string> {
    await this.ensureDirectory(code, holdsCode);
    const stagedPath = this.resolveInside(
      `${this.codeOf(code)}/${UPLOAD_PREFIX}${randomUUID()}`,
    );
    await assertRealPathInside(this.root, stagedPath);
    await this.sweepStaleUploads(code);
    return stagedPath;
  }

  /**
   * Creates a missing directory under the data lock, and only while the problem
   * still has `code`, so a rename cannot be undone. An existing one needs no
   * lock.
   */
  private async ensureDirectory(
    code: string,
    holdsCode?: HoldsCode,
  ): Promise<void> {
    if (await this.exists(code)) return;
    await withRedisLock(
      this.redis,
      {
        key: this.lockKey(code),
        ttlSeconds: STAGE_DIRECTORY_LOCK_SECONDS,
        waitSeconds: STAGE_DIRECTORY_LOCK_SECONDS,
        busyMessage:
          "Another change to this problem's data is in progress, try again",
      },
      async () => {
        await assertHoldsCode(holdsCode);
        await mkdir(this.directoryOf(code), { recursive: true });
      },
    );
  }

  /** Drops the staged files an hour old, left by crashed requests. */
  private async sweepStaleUploads(code: string): Promise<void> {
    const oldest = Date.now() - STALE_UPLOAD_MS;
    for (const entry of await readdir(this.directoryOf(code))) {
      if (!entry.startsWith(UPLOAD_PREFIX)) continue;
      const path = this.resolveInside(`${code}/${entry}`);
      const stats = await lstat(path).catch(() => null);
      if (stats?.isFile() && stats.mtimeMs < oldest)
        await rm(path, { force: true });
    }
  }

  /** Removes the writing markers of killed processes: judges would wait on them until the next save. */
  async dropDeadMarkers(): Promise<void> {
    for (const entry of await readdir(this.root, { withFileTypes: true }))
      if (entry.isDirectory() && PROBLEM_CODE_PATTERN.test(entry.name))
        await this.dropDeadMarker(entry.name);
  }

  /** A marker is dead when its lock is free; the lock is held meanwhile, so no new writer loses its own. */
  private async dropDeadMarker(code: string): Promise<void> {
    const marker = this.markerPath(code);
    if (!(await lstat(marker).catch(() => null))) return;
    const key = this.lockKey(code);
    if (await this.redis.exists(key)) return;
    await withRedisLock(
      this.redis,
      {
        key,
        ttlSeconds: DATA_WRITE_LOCK_SECONDS,
        busyMessage: `A data write of ${code} has just started`,
      },
      () => rm(marker, { force: true }),
    );
  }

  /** Only a regular file at a path handed out by `stageUpload` for this code can be committed. */
  async commitUpload(
    code: string,
    stagedPath: string,
    name: string,
  ): Promise<void> {
    const staged = basename(stagedPath);
    if (
      dirname(stagedPath) !== this.directoryOf(code) ||
      !staged.startsWith(UPLOAD_PREFIX) ||
      !(await lstat(stagedPath)).isFile()
    )
      throw new Error(`Not a staged upload of ${code}: ${stagedPath}`);
    const target = this.pathOf(code, name);
    await assertRealPathInside(this.root, target);
    await rename(stagedPath, target);
  }

  /**
   * Where the package of import job `jobId` lives: the api writes it there and
   * the worker, which is given only the job id, reads it from the same place.
   */
  importPackagePathOf(jobId: string): string {
    return this.resolveInside(
      `${IMPORTS_DIRECTORY}/${this.safeName(jobId)}.zip`,
    );
  }

  /**
   * Uploaded Polygon packages wait here for the worker; the api streams
   * straight into this path. Packages of lost jobs are swept on the way.
   */
  async importPackagePath(jobId: string): Promise<string> {
    const path = this.importPackagePathOf(jobId);
    await mkdir(dirname(path), { recursive: true });
    await assertRealPathInside(this.root, path);
    await this.sweepStaleImports(dirname(path));
    return path;
  }

  private async sweepStaleImports(directory: string): Promise<void> {
    const oldest = Date.now() - STALE_IMPORT_MS;
    for (const entry of await readdir(directory)) {
      const path = resolve(directory, entry);
      const stats = await lstat(path).catch(() => null);
      if (stats?.isFile() && stats.mtimeMs < oldest)
        await rm(path, { force: true }).catch(() => undefined);
    }
  }

  private codeOf(code: string): string {
    this.directoryOf(code);
    return code;
  }

  private safeName(name: string): string {
    if (!SAFE_SEGMENT.test(name) || name.includes('..'))
      throw new Error(`Unsafe data file name: ${name}`);
    return name;
  }

  private resolveInside(relativePath: string): string {
    return resolveInside(this.root, relativePath, 'PROBLEM_DATA_ROOT');
  }
}

async function assertHoldsCode(holdsCode?: HoldsCode): Promise<void> {
  if (holdsCode && !(await holdsCode())) throw codeChanged();
}
