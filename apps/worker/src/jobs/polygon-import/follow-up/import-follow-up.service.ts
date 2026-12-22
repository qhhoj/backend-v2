import { Injectable } from '@nestjs/common';
import { InjectJob, JobProducer } from '@libs/common';
import { STATEMENT_LANGUAGES } from '@libs/database';
import { judgingJobs } from '@libs/judging';
import type { ProblemRescoreJob } from '@libs/judging';
import { PdfCacheService, problemJobs } from '@libs/problems';
import type { PdfRenderJob, PolygonImportJob } from '@libs/problems';
import { runSteps } from '../import-attention';
import type { ImportAttention } from '../import-attention';
import type { ImportedProblem } from '../polygon-import.types';
import type { WrittenImport } from '../write/data-files-writer.service';
import { ImportSourceChecks } from './import-source-checks';

/** Refreshes what a committed import made stale. Never throws, so the import stands. */
@Injectable()
export class ImportFollowUp {
  constructor(
    private readonly sourceChecks: ImportSourceChecks,
    private readonly pdfCache: PdfCacheService,
    @InjectJob(problemJobs.pdf)
    private readonly renders: JobProducer<PdfRenderJob>,
    @InjectJob(judgingJobs.problemRescore)
    private readonly rescores: JobProducer<ProblemRescoreJob>,
  ) {}

  /** The checker and interactor are compiled on a judge only once the data files are in place. */
  async afterDataWrite(
    job: PolygonImportJob,
    { applied, attention }: WrittenImport,
    imported: ImportedProblem,
  ): Promise<ImportAttention> {
    const pdfAttention = await this.afterCommit(job, applied.problemId);
    if (attention || pdfAttention) return attention ?? pdfAttention;
    await this.sourceChecks.checkAfterImport(applied, imported);
    return undefined;
  }

  /** What the commit alone makes stale, whether or not the data files are in place. */
  async afterCommit(
    job: PolygonImportJob,
    problemId: string,
  ): Promise<ImportAttention> {
    // A create has no submissions yet.
    if (job.mode === 'update') await this.rescores.enqueue({ problemId });
    return runSteps(job.code, [
      ['dropping the cached PDFs', () => this.dropPdfs(job.code)],
    ]);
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
