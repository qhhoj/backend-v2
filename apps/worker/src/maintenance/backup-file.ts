import { mkdir, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RowChange } from './content-job';

/**
 * Holds each row's `before` and `after`. Never overwrites a file, and only its
 * owner can read it. Each chunk is on disk before its rows are written.
 */
export class BackupFile {
  private constructor(private readonly handle: FileHandle) {}

  static async create(path: string): Promise<BackupFile> {
    await mkdir(dirname(path), { recursive: true });
    return new BackupFile(await open(path, 'wx', 0o600));
  }

  async append(changes: readonly RowChange[]): Promise<void> {
    if (!changes.length) return;
    const lines = changes.map(({ collection, id, before, after }) =>
      JSON.stringify({ collection, id, before, after }),
    );
    await this.handle.appendFile(`${lines.join('\n')}\n`);
    await this.handle.sync();
  }

  close(): Promise<void> {
    return this.handle.close();
  }
}
