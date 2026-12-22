import { Injectable, Logger } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { InjectJob, JobProducer, StorageService } from '@libs/common';
import { STATEMENT_LANGUAGES } from '@libs/database';
import { judgingJobs } from '@libs/judging';
import type { ProblemRescoreJob } from '@libs/judging';
import {
  PdfCacheService,
  ProblemDataFilesService,
  problemJobs,
} from '@libs/problems';
import type {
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
import { dataFilesFailed, runSteps } from './import-attention';
import type { ImportAttention } from './import-attention';
import { ImportQuota } from './import-quota.service';
import { importSummaryOf } from './import-summary';
import { ImportTracker } from './import-tracker';
import { PolygonImportRepository } from './polygon-import.repository';
import type {
  AppliedImport,
  CommittedImport,
  ImportedProblem,
  ImportRun,
  ImportTarget,
  ReadPackage,
} from './polygon-import.types';
import type { LocalSettings } from './read/local-edits';
import { LocalSettingsReader } from './read/local-settings-reader.service';
import { PackageDownload } from './read/package-download.service';
import { isStandard, PackageReader } from './read/package-reader.service';
import { PandocService } from './read/pandoc.service';
import { PolygonPackage, repackTests } from './read/polygon-package';
import { SavedImages } from './read/saved-images';
import { CommittedImportRepository } from './write/committed-import.repository';
import { DataFilesWriter } from './write/data-files-writer.service';
import type {
  StagedFile,
  WrittenImport,
} from './write/data-files-writer.service';
import { ProblemWriter } from './write/problem-writer.service';

/** What the job found before it opened the package. */
interface ImportContext {
  run: ImportRun;
  target: ImportTarget;
  /** Syncs only: the settings the setter may have edited since the last import. */
  local: LocalSettings | null;
  /** Set when an earlier delivery of this job committed: only its file writes are left. */
  committed: CommittedImport | null;
  tracker: ImportTracker;
}

/** The job's result: the problem, the conversion summary, what a sync kept, and whether it needs a repair. */
function resultOf(
  job: PolygonImportJob,
  applied: AppliedImport,
  read: ReadPackage,
  attention: ImportAttention,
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
    private readonly problemWriter: ProblemWriter,
    private readonly filesWriter: DataFilesWriter,
    private readonly standardTests: StandardPackageTests,
    private readonly quota: ImportQuota,
    private readonly sourceChecks: ImportSourceChecks,
    @InjectJob(problemJobs.pdf)
    private readonly renders: JobProducer<PdfRenderJob>,
    @InjectJob(judgingJobs.problemRescore)
    private readonly rescores: JobProducer<ProblemRescoreJob>,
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

  /**
   * Finishes an import whose worker stopped after the commit. The problem
   * exists, so a failure here is `attention`, never a failed import.
   */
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
    context: ImportContext,
  ): Promise<PolygonImportResult> {
    const { local, committed, tracker } = context;
    const pkg = await PolygonPackage.open(packagePath);
    const images = new SavedImages(this.storage);
    let staged: StagedFile[] = [];
    let keepsSaved = false;
    try {
      await tracker.progress({ step: 'statements', done: null, total: null });
      const read = await this.reader.read(pkg, job, {
        images,
        local,
        committed,
      });
      const generated = isStandard(job)
        ? await this.generateTests(packagePath, { pkg, read }, job, context)
        : null;
      await tracker.progress({ step: 'tests', done: null, total: null });
      const testsArchive = generated
        ? createReadStream(generated)
        : repackTests(pkg, read.plan.tests);
      staged = await this.filesWriter.stage(job.code, testsArchive, read);
      tracker.enter('saving');
      const written = await this.filesWriter.writeWith(
        job.code,
        { staged, read },
        async () => {
          const applied = await this.commit(job, read.imported, context);
          // The statements of an earlier commit name the images that commit saved.
          keepsSaved = committed === null;
          tracker.enter('finishing');
          return applied;
        },
      );
      const attention = await this.afterDataWrite(job, written, read.imported);
      return resultOf(job, written.applied, read, attention);
    } finally {
      if (!keepsSaved) {
        await images.removeAll();
        await this.filesWriter.discard(job.code, staged);
      }
      await pkg.close();
    }
  }

  /** A standard package has no generated tests: a judge makes them, and the result zip becomes `tests.zip`. */
  private async generateTests(
    packagePath: string,
    { pkg, read }: { pkg: PolygonPackage; read: ReadPackage },
    job: PolygonImportJob,
    { target, committed, tracker }: ImportContext,
  ): Promise<string> {
    await tracker.progress({ step: 'generating', done: null, total: null });
    const destination = generatedTestsPathOf(packagePath);
    await this.standardTests.generate(pkg, read, destination);
    if (!committed) await this.quota.assertFits(job, target, destination);
    return destination;
  }

  /** The import as this run commits it, or as an earlier delivery of the job did. */
  private async commit(
    job: PolygonImportJob,
    imported: ImportedProblem,
    { run, target, committed }: ImportContext,
  ): Promise<AppliedImport> {
    if (committed) {
      await this.committedImports.assertUnchangedSince(
        committed.applied,
        job.code,
      );
      return committed.applied;
    }
    await this.checks.assertNoRunningContest(job, run.queuedAt);
    return this.problemWriter.write(job, { jobId: run.id, imported, target });
  }

  /** What the commit alone makes stale, whether or not the data files are in place. Never throws. */
  private async refreshAfterCommit(
    job: PolygonImportJob,
    problemId: string,
  ): Promise<ImportAttention> {
    // A create has no submissions yet.
    if (job.mode === 'update') await this.rescores.enqueue({ problemId });
    return runSteps(job.code, [
      ['dropping the cached PDFs', () => this.dropPdfs(job.code)],
    ]);
  }

  /** The checker and interactor are compiled on a judge only once the data files are in place. */
  private async afterDataWrite(
    job: PolygonImportJob,
    { applied, attention }: WrittenImport,
    imported: ImportedProblem,
  ): Promise<ImportAttention> {
    const pdfAttention = await this.refreshAfterCommit(job, applied.problemId);
    if (attention || pdfAttention) return attention ?? pdfAttention;
    await this.sourceChecks.checkAfterImport(applied, imported);
    return undefined;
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
