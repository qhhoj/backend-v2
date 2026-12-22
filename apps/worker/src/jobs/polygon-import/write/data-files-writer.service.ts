import { Inject, Injectable, Logger } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { AppError, atomicWrite, TUNING } from '@libs/common';
import { dataFileNamesOf } from '@libs/database';
import { ProblemDataFilesService } from '@libs/problems';
import { runSteps } from '../import-attention';
import type { ImportAttention, ImportStep } from '../import-attention';
import { PolygonImportError } from '../polygon-import.error';
import type { AppliedImport, ReadPackage } from '../polygon-import.types';
import {
  CHECKER_FILE,
  INTERACTOR_FILE,
  TESTS_ARCHIVE,
} from '../read/polygon-package';
import { ImportedProblemRepository } from './imported-problem.repository';

export interface ImportTuning {
  /** How long an import waits for an API data write that holds the problem's data lock. */
  importDataLockSeconds: number;
}
export const IMPORT_TUNING: ImportTuning = { importDataLockSeconds: 60 };

/** A data file written beside the final one and renamed into place only after the transaction matched. */
export interface StagedFile {
  name: string;
  stagedPath: string;
}

/** The committed import and, when a data step failed after the commit, why it needs attention. */
export interface WrittenImport {
  applied: AppliedImport;
  attention: ImportAttention;
}

/** `withDataWrite` refused the lock: another data change held it for the whole wait. */
const isLockBusy = (error: unknown): boolean =>
  error instanceof AppError &&
  error.status === 409 &&
  (error.extra?.issues as Array<{ code: string }> | undefined)?.some(
    (issue) => issue.code === 'busy',
  ) === true;

const dataLockBusyError = () =>
  new PolygonImportError(
    "another change to this problem's data is in progress, try again",
    'problem_changed',
  );

const removeStaged = async (staged: StagedFile[]): Promise<void> => {
  await Promise.all(
    staged.map(({ stagedPath }) => rm(stagedPath, { force: true })),
  );
};

/** Puts the data files of an import in place, together with its commit. */
@Injectable()
export class DataFilesWriter {
  private readonly logger = new Logger(DataFilesWriter.name);

  constructor(
    private readonly files: ProblemDataFilesService,
    private readonly problems: ImportedProblemRepository,
    @Inject(TUNING) private readonly tuning: ImportTuning,
  ) {}

  /**
   * A sync that keeps the local checker or interactor leaves its file alone,
   * even if the package has one with the same name.
   */
  async stage(
    code: string,
    testsArchive: Readable,
    { sources, imported }: Pick<ReadPackage, 'sources' | 'imported'>,
  ): Promise<StagedFile[]> {
    const kept = imported.localEdits?.kept ?? [];
    const staged: StagedFile[] = [];
    const add = async (name: string, content: Buffer | Readable | null) => {
      if (content === null) return;
      const stagedPath = await this.files.stageUpload(code);
      staged.push({ name, stagedPath });
      await atomicWrite(stagedPath, content);
    };
    try {
      await add(TESTS_ARCHIVE, testsArchive);
      if (!kept.includes('checker'))
        await add(CHECKER_FILE, sources.customChecker);
      if (!kept.includes('grader'))
        await add(INTERACTOR_FILE, sources.customGrader);
      for (const [name, content] of sources.helperHeaders)
        if (imported.data.helperHeaders.includes(name))
          await add(name, content);
    } catch (error) {
      await removeStaged(staged);
      throw error;
    }
    return staged;
  }

  /** Best effort: what an import that did not commit left beside the live files. */
  async discard(code: string, staged: StagedFile[]): Promise<void> {
    await removeStaged(staged).catch(() => undefined);
    await this.files.removeDirectoryIfEmpty(code).catch(() => undefined);
  }

  /**
   * The data lock is held from before the commit until the stamp, so no api
   * data write lands between the commit and the files.
   */
  async writeWith(
    code: string,
    files: { staged: StagedFile[]; read: ReadPackage },
    commit: () => Promise<AppliedImport>,
  ): Promise<WrittenImport> {
    const write = async (): Promise<WrittenImport> => {
      const applied = await commit();
      const attention = await runSteps(
        code,
        this.stepsOf(code, applied, files),
      );
      if (!attention) await this.recordBytes(applied.problemId, code);
      return { applied, attention };
    };
    try {
      return await this.files.withDataWrite(code, write, {
        waitSeconds: this.tuning.importDataLockSeconds,
      });
    } catch (error) {
      throw isLockBusy(error) ? dataLockBusyError() : error;
    }
  }

  /**
   * Removes files that the new configuration does not name. A kept local
   * checker or interactor is named, so it stays.
   */
  private stepsOf(
    code: string,
    { previousFiles, dataVersion }: AppliedImport,
    { staged, read }: { staged: StagedFile[]; read: ReadPackage },
  ): ImportStep[] {
    const kept = new Set(dataFileNamesOf(read.imported.data));
    return [
      [
        'moving the data files into place',
        async () => {
          for (const { name, stagedPath } of staged)
            await this.files.commitUpload(code, stagedPath, name);
        },
      ],
      [
        'removing the unused data files',
        async () => {
          for (const name of previousFiles)
            if (!kept.has(name)) await this.files.removeFile(code, name);
        },
      ],
      [
        'writing init.yml',
        () =>
          read.yaml === null
            ? this.files.removeInit(code)
            : this.files.writeInit(code, read.yaml),
      ],
      [
        'stamping the data version',
        () => this.files.writeDataVersion(code, dataVersion),
      ],
    ];
  }

  /**
   * Measured under the data lock, after the files are in place. The import
   * stands when measuring fails: the backfill and the next data write fix the
   * number.
   */
  private async recordBytes(problemId: string, code: string): Promise<void> {
    try {
      await this.problems.setDataBytes(
        problemId,
        await this.files.bytesOf(code),
      );
    } catch (error) {
      this.logger.warn(
        `Polygon import of ${code}: dataBytes not recorded: ${(error as Error).message}`,
      );
    }
  }
}
