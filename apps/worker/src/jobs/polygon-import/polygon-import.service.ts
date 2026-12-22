import { Inject, Injectable, Logger } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import {
  AppError,
  atomicWrite,
  InjectJob,
  JobProducer,
  StorageService,
  TUNING,
} from '@libs/common';
import { dataFileNamesOf, STATEMENT_LANGUAGES } from '@libs/database';
import { judgingJobs } from '@libs/judging';
import type { ProblemRescoreJob } from '@libs/judging';
import {
  PdfCacheService,
  ProblemDataFilesService,
  problemJobs,
} from '@libs/problems';
import type {
  ImportErrorParams,
  PdfRenderJob,
  PolygonImportJob,
  PolygonImportResult,
} from '@libs/problems';
import { ImportChecks } from './check/import-checks.service';
import { ImportSourceChecks } from './follow-up/import-source-checks';
import {
  generatedTestsPathOf,
  StandardPackageTests,
} from './generate/standard-package-tests';
import { ImportQuota } from './import-quota.service';
import { importSummaryOf } from './import-summary';
import { ImportTracker } from './import-tracker';
import { PolygonImportError } from './polygon-import.error';
import { PolygonImportRepository } from './polygon-import.repository';
import type {
  AppliedImport,
  CommittedImport,
  ImportRun,
  ImportTarget,
  ReadPackage,
} from './polygon-import.types';
import type { LocalSettings } from './read/local-edits';
import { LocalSettingsReader } from './read/local-settings-reader.service';
import { PackageDownload } from './read/package-download.service';
import { isStandard, PackageReader } from './read/package-reader.service';
import { PandocService } from './read/pandoc.service';
import {
  CHECKER_FILE,
  INTERACTOR_FILE,
  PolygonPackage,
  repackTests,
  TESTS_ARCHIVE,
} from './read/polygon-package';
import { SavedImages } from './read/saved-images';
import { CommittedImportRepository } from './write/committed-import.repository';
import { ImportedProblemRepository } from './write/imported-problem.repository';
import { ProblemWriter } from './write/problem-writer.service';

/** A data file written beside the final one and renamed into place only after the transaction matched. */
interface StagedFile {
  name: string;
  stagedPath: string;
}

/** What the job found before it opened the package. */
interface ImportContext {
  target: ImportTarget;
  /** Syncs only: the settings the setter may have edited since the last import. */
  local: LocalSettings | null;
  tracker: ImportTracker;
  run: ImportRun;
  /** Set when an earlier delivery of this job committed: only its file writes are left. */
  committed: CommittedImport | null;
}

/** What `commitWithData` needs beside the job: the read package, its staged files, and where the import goes. */
interface CommitInput extends Pick<
  ImportContext,
  'target' | 'tracker' | 'run' | 'committed'
> {
  read: ReadPackage;
  staged: StagedFile[];
}

/** The committed import and, when a data step failed after the commit, why it needs attention. */
interface WrittenImport {
  applied: AppliedImport;
  attention: PolygonImportResult['attention'];
}

export interface ImportTuning {
  /** How long an import waits for an API data write that holds the problem's data lock. */
  importDataLockSeconds: number;
}
export const IMPORT_TUNING: ImportTuning = { importDataLockSeconds: 60 };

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

/** `params.step` names the step that failed, as the message does. */
const needsAttention = (
  message: string,
  params: ImportErrorParams,
): PolygonImportResult['attention'] => ({
  code: 'imported_needs_attention',
  params,
  message,
});

const dataFilesFailed = () =>
  needsAttention(
    'the problem was imported, but writing its data files failed',
    { step: 'writing its data files' },
  );

/** The job's result: the problem, the conversion summary, what a sync kept, and whether it needs a repair. */
function resultOf(
  job: PolygonImportJob,
  applied: AppliedImport,
  read: ReadPackage,
  attention: PolygonImportResult['attention'],
): PolygonImportResult {
  const { localEdits } = read.imported;
  return {
    problemId: applied.problemId,
    code: job.code,
    summary: importSummaryOf(read.assets, read.plan, read.imported),
    ...(localEdits && { localEdits }),
    ...(attention && { attention }),
  };
}

@Injectable()
export class PolygonImportService {
  private readonly logger = new Logger(PolygonImportService.name);

  constructor(
    private readonly checks: ImportChecks,
    private readonly downloads: PackageDownload,
    private readonly localSettings: LocalSettingsReader,
    private readonly pandoc: PandocService,
    private readonly reader: PackageReader,
    private readonly storage: StorageService,
    private readonly dataFiles: ProblemDataFilesService,
    private readonly pdfCache: PdfCacheService,
    private readonly repository: PolygonImportRepository,
    private readonly committedImports: CommittedImportRepository,
    private readonly problems: ImportedProblemRepository,
    private readonly writer: ProblemWriter,
    private readonly standardTests: StandardPackageTests,
    private readonly quota: ImportQuota,
    private readonly sourceChecks: ImportSourceChecks,
    @InjectJob(problemJobs.pdf)
    private readonly renders: JobProducer<PdfRenderJob>,
    @InjectJob(judgingJobs.problemRescore)
    private readonly rescores: JobProducer<ProblemRescoreJob>,
    @Inject(TUNING) private readonly tuning: ImportTuning,
  ) {}

  /**
   * A sync that another one already applied ends at once. The package is
   * removed however the job ends.
   */
  async import(
    run: ImportRun,
    job: PolygonImportJob,
    tracker = new ImportTracker(),
  ): Promise<PolygonImportResult> {
    const synced = await this.repository.syncedMeanwhile(job, run.queuedAt);
    if (synced) return { problemId: synced, code: job.code };
    const packagePath = this.dataFiles.importPackagePathOf(run.id);
    try {
      const committed = await this.committedImports.find(run, job);
      if (committed) return await this.finish(committed, run, job, tracker);
      await this.pandoc.assertAvailable();
      const target = await this.checks.resolveTarget(job, run.queuedAt);
      if (job.polygon) {
        await this.downloads.run(run.id, job.polygon, tracker);
        await this.quota.assertFits(job, target, packagePath);
      }
      const local = await this.localSettings.read(job.code, target?.settings);
      return await this.importPackage(packagePath, job, {
        target,
        local,
        tracker,
        run,
        committed: null,
      });
    } finally {
      await rm(packagePath, { force: true });
      await rm(generatedTestsPathOf(packagePath), { force: true });
    }
  }

  /** Finishes an import whose worker stopped after the commit. The problem exists, so a failure here
   * is `attention`, never a failed import. */
  private async finish(
    committed: CommittedImport,
    run: ImportRun,
    job: PolygonImportJob,
    tracker: ImportTracker,
  ): Promise<PolygonImportResult> {
    const { problemId } = committed.applied;
    try {
      if (job.polygon) await this.downloads.run(run.id, job.polygon, tracker);
      return await this.importPackage(
        this.dataFiles.importPackagePathOf(run.id),
        job,
        { target: null, local: null, tracker, run, committed },
      );
    } catch (error) {
      this.logger.error(
        `Polygon import of ${job.code}: committed, but finishing it failed`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.refreshAfterCommit(job, problemId);
      return { problemId, code: job.code, attention: dataFilesFailed() };
    }
  }

  /**
   * Does everything that can fail before the database write. Before the commit
   * a failure removes saved files, but after it Mongo is the truth and they
   * stay.
   */
  private async importPackage(
    packagePath: string,
    job: PolygonImportJob,
    { target, local, tracker, run, committed }: ImportContext,
  ): Promise<PolygonImportResult> {
    const pkg = await PolygonPackage.open(packagePath);
    const images = new SavedImages(this.storage);
    const staged: StagedFile[] = [];
    let keepsSaved = false;
    try {
      await tracker.progress({ step: 'statements', done: null, total: null });
      const read = await this.reader.read(pkg, job, {
        images,
        local,
        committed,
      });
      const generated = isStandard(job)
        ? await this.generateStandardTests(
            packagePath,
            { pkg, read },
            { job, target, tracker, committed },
          )
        : null;
      await tracker.progress({ step: 'tests', done: null, total: null });
      const testsArchive = generated
        ? createReadStream(generated)
        : repackTests(pkg, read.plan.tests);
      staged.push(...(await this.stageFiles(job.code, testsArchive, read)));
      tracker.enter('saving');
      const written = await this.commitWithData(
        job,
        { read, staged, target, tracker, run, committed },
        // The statements of an earlier commit name the images that commit saved.
        () => (keepsSaved = committed === null),
      );
      const attention = await this.afterDataWrite(job, written, read);
      return resultOf(job, written.applied, read, attention);
    } finally {
      if (!keepsSaved) await this.undo(job, images, staged);
      await pkg.close();
    }
  }

  /** A standard package has no generated tests: a judge makes them, and the result zip becomes `tests.zip`. */
  private async generateStandardTests(
    packagePath: string,
    { pkg, read }: { pkg: PolygonPackage; read: ReadPackage },
    {
      job,
      target,
      tracker,
      committed,
    }: Pick<ImportContext, 'target' | 'tracker' | 'committed'> & {
      job: PolygonImportJob;
    },
  ): Promise<string> {
    await tracker.progress({ step: 'generating', done: null, total: null });
    const destination = generatedTestsPathOf(packagePath);
    await this.standardTests.generate(pkg, read, destination);
    if (!committed) await this.quota.assertFits(job, target, destination);
    return destination;
  }

  /**
   * The data lock is held from before the transaction until the stamp, so no
   * api data write lands between the commit and the files.
   */
  private async commitWithData(
    job: PolygonImportJob,
    { read, staged, target, tracker, run, committed }: CommitInput,
    onCommitted: () => void,
  ): Promise<WrittenImport> {
    const write = async (): Promise<WrittenImport> => {
      if (committed)
        await this.committedImports.assertUnchangedSince(
          committed.applied,
          job.code,
        );
      const applied =
        committed?.applied ?? (await this.commit(job, { read, target, run }));
      onCommitted();
      tracker.enter('finishing');
      const attention = await this.attentionOnFailure(job.code, async () => {
        await this.runSteps(
          job.code,
          this.dataSteps(job.code, applied, staged, read),
        );
        await this.recordDataBytes(applied.problemId, job.code);
      });
      return { applied, attention };
    };
    try {
      return await this.dataFiles.withDataWrite(job.code, write, {
        waitSeconds: this.tuning.importDataLockSeconds,
      });
    } catch (error) {
      throw isLockBusy(error) ? dataLockBusyError() : error;
    }
  }

  /** What the commit alone makes stale, whether or not the data files are in place. Never throws. */
  private async refreshAfterCommit(
    job: PolygonImportJob,
    problemId: string,
  ): Promise<PolygonImportResult['attention']> {
    // A create has no submissions yet.
    if (job.mode === 'update') await this.rescores.enqueue({ problemId });
    return this.attentionOnFailure(job.code, () =>
      this.runSteps(job.code, [
        ['dropping the cached PDFs', () => this.dropPdfs(job.code)],
      ]),
    );
  }

  private async commit(
    job: PolygonImportJob,
    { read, target, run }: Pick<CommitInput, 'read' | 'target' | 'run'>,
  ): Promise<AppliedImport> {
    await this.checks.assertNoRunningContest(job, run.queuedAt);
    return this.writer.write(job, {
      jobId: run.id,
      imported: read.imported,
      target,
    });
  }

  /** The checker and interactor are compiled on a judge only once the data files are in place. */
  private async afterDataWrite(
    job: PolygonImportJob,
    { applied, attention }: WrittenImport,
    read: Pick<ReadPackage, 'imported'>,
  ): Promise<PolygonImportResult['attention']> {
    const pdfAttention = await this.refreshAfterCommit(job, applied.problemId);
    if (attention || pdfAttention) return attention ?? pdfAttention;
    return this.attentionOnFailure(job.code, async () => {
      await this.sourceChecks.checkAfterImport(applied, read.imported);
    });
  }

  /**
   * A failure after the commit leaves the problem imported, so it is logged
   * with its cause and comes back as `attention` (the job completes: an import
   * that needs a repair, never "Import failed").
   */
  private async attentionOnFailure(
    code: string,
    work: () => Promise<void>,
  ): Promise<PolygonImportResult['attention']> {
    try {
      await work();
      return undefined;
    } catch (error) {
      // `runSteps` logged its own failures with their cause.
      if (error instanceof PolygonImportError)
        return needsAttention(error.message, error.params);
      this.logger.error(
        `Polygon import of ${code}: committed, but the data write failed`,
        error instanceof Error ? error.stack : String(error),
      );
      return dataFilesFailed();
    }
  }

  /**
   * Measured under the data lock, after the files are in place. The import
   * stands when measuring fails: the backfill and the next data write fix the
   * number.
   */
  private async recordDataBytes(
    problemId: string,
    code: string,
  ): Promise<void> {
    try {
      await this.problems.setDataBytes(
        problemId,
        await this.dataFiles.bytesOf(code),
      );
    } catch (error) {
      this.logger.warn(
        `Polygon import of ${code}: dataBytes not recorded: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Removes files that the new configuration does not name. A kept local
   * checker or interactor is named, so it stays.
   */
  private dataSteps(
    code: string,
    applied: AppliedImport,
    staged: StagedFile[],
    { yaml, imported }: Pick<ReadPackage, 'yaml' | 'imported'>,
  ): Array<[string, () => Promise<unknown>]> {
    const kept = new Set(dataFileNamesOf(imported.data));
    return [
      [
        'moving the data files into place',
        async () => {
          for (const { name, stagedPath } of staged)
            await this.dataFiles.commitUpload(code, stagedPath, name);
        },
      ],
      [
        'removing the unused data files',
        async () => {
          for (const name of applied.previousFiles)
            if (!kept.has(name)) await this.dataFiles.removeFile(code, name);
        },
      ],
      [
        'writing init.yml',
        () =>
          yaml === null
            ? this.dataFiles.removeInit(code)
            : this.dataFiles.writeInit(code, yaml),
      ],
      [
        'stamping the data version',
        () => this.dataFiles.writeDataVersion(code, applied.dataVersion),
      ],
    ];
  }

  private async runSteps(
    code: string,
    steps: Array<[string, () => Promise<unknown>]>,
  ): Promise<void> {
    for (const [step, work] of steps)
      try {
        await work();
      } catch (error) {
        this.logger.error(
          `Polygon import of ${code}: committed, but ${step} failed`,
          error instanceof Error ? error.stack : String(error),
        );
        throw new PolygonImportError(
          `the problem was imported, but ${step} failed`,
          'imported_needs_attention',
          { step },
        );
      }
  }

  private async undo(
    job: PolygonImportJob,
    images: SavedImages,
    staged: StagedFile[],
  ): Promise<void> {
    await images.removeAll();
    await Promise.all(
      staged.map(({ stagedPath }) => rm(stagedPath, { force: true })),
    ).catch(() => undefined);
    await this.dataFiles
      .removeDirectoryIfEmpty(job.code)
      .catch(() => undefined);
  }

  /**
   * A sync that keeps the local checker or interactor leaves its file alone,
   * even if the package has one with the same name.
   */
  private async stageFiles(
    code: string,
    testsArchive: Readable,
    { sources, imported }: Pick<ReadPackage, 'sources' | 'imported'>,
  ): Promise<StagedFile[]> {
    const kept = imported.localEdits?.kept ?? [];
    const staged: StagedFile[] = [];
    const stage = async (name: string, content: Buffer | Readable | null) => {
      if (content === null) return;
      const stagedPath = await this.dataFiles.stageUpload(code);
      staged.push({ name, stagedPath });
      await atomicWrite(stagedPath, content);
    };
    try {
      await stage(TESTS_ARCHIVE, testsArchive);
      if (!kept.includes('checker'))
        await stage(CHECKER_FILE, sources.customChecker);
      if (!kept.includes('grader'))
        await stage(INTERACTOR_FILE, sources.customGrader);
      for (const [name, content] of sources.helperHeaders)
        if (imported.data.helperHeaders.includes(name))
          await stage(name, content);
    } catch (error) {
      await Promise.all(
        staged.map(({ stagedPath }) => rm(stagedPath, { force: true })),
      );
      throw error;
    }
    return staged;
  }

  /**
   * The editor drops cached PDFs and queued render jobs (a failed one would
   * keep answering 503) on a statement change; the worker does the same
   * directly.
   */
  private async dropPdfs(code: string): Promise<void> {
    await this.pdfCache.delete(code);
    await Promise.all(
      STATEMENT_LANGUAGES.map((lang) =>
        this.renders.remove(this.renders.idOf({ code, lang })),
      ),
    );
  }
}
