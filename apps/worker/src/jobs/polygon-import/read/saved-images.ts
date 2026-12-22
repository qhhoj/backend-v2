import type { StorageService } from '@libs/common';
import { newId } from '@libs/database';
import { extensionOf } from '@libs/problems';

/**
 * The statement images of one import. They are saved as they are found, so an
 * import that fails must take them back.
 */
export class SavedImages {
  private readonly paths: string[] = [];

  constructor(private readonly storage: StorageService) {}

  /** `rehostImages` has already sniffed the bytes and sanitised SVG; the extension follows the sniffed type. */
  async save(bytes: Buffer, name: string): Promise<string> {
    const path = `images/${newId()}.${extensionOf(name)}`;
    const url = await this.storage.save(path, bytes);
    this.paths.push(path);
    return url;
  }

  /** Best effort: nothing names an image that stays behind. */
  async removeAll(): Promise<void> {
    await Promise.all(
      this.paths.map((path) => this.storage.delete(path)),
    ).catch(() => undefined);
  }
}
