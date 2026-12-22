import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import type { ProblemData } from '@libs/database';
import { ProblemDataFilesService } from '@libs/problems';
import type { TargetSettings } from '../polygon-import.types';
import { editedSince, settingsNamedIn, sourceHashOf } from './local-edits';
import type { LocalSettings, SettingsState, SourceHashes } from './local-edits';

@Injectable()
export class LocalSettingsReader {
  constructor(private readonly dataFiles: ProblemDataFilesService) {}

  /**
   * A sync's view of the current settings and which the setter edited since the
   * last import. Null for other imports.
   */
  async read(
    code: string,
    settings: TargetSettings | null | undefined,
  ): Promise<LocalSettings | null> {
    if (!settings) return null;
    const { values, imported, revisedFields } = settings;
    const state: SettingsState = {
      ...values,
      sourceHashes: await this.sourceHashes(code, values.data),
    };
    return {
      state,
      edited: imported
        ? editedSince(imported, state)
        : settingsNamedIn(revisedFields),
    };
  }

  private async sourceHashes(
    code: string,
    data: ProblemData,
  ): Promise<SourceHashes> {
    const helperHeaders: SourceHashes['helperHeaders'] = {};
    for (const name of data.helperHeaders ?? [])
      helperHeaders[name] = await this.sourceHash(code, name);
    return {
      customChecker: await this.sourceHash(code, data.customChecker),
      customGrader: await this.sourceHash(code, data.customGrader),
      helperHeaders,
    };
  }

  /** A missing file reads as none: the setter's configuration names a file the problem lost. */
  private async sourceHash(
    code: string,
    name: string | null,
  ): Promise<string | null> {
    if (!name) return null;
    const content = await readFile(this.dataFiles.pathOf(code, name)).catch(
      () => null,
    );
    return sourceHashOf(content);
  }
}
