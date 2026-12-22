import { Injectable } from '@nestjs/common';
import { InjectJob } from '@libs/common';
import type { JobProducer } from '@libs/common';
import type {
  CheckedSourceKind,
  DataFileKind,
  ProblemData,
  SourceCheck,
  SourceChecks,
} from '@libs/database';
import { problemJobs } from '@libs/problems';
import type { SourceCheckJob } from '@libs/problems';
import { ProblemsRepository } from '../core/problems.repository';

const isChecked = (kind: DataFileKind): kind is CheckedSourceKind =>
  kind === 'customChecker' || kind === 'customGrader';
/** The uploaded header compiles beside the checker, so changing it re-checks the checker. */
const checkedKindOf = (kind: DataFileKind): DataFileKind =>
  kind === 'customHeader' ? 'customChecker' : kind;

/** Only an interactor compiles on its own; a signature grader needs the contestant's code, so it is not checked. */
const compilesAlone = (kind: CheckedSourceKind, data: ProblemData): boolean =>
  kind === 'customChecker' || data.grader === 'interactive';

/** `dataVersion` only ties the row to its job; the editor does not get it. */
const shownCheck = (
  check: SourceCheck | null | undefined,
): SourceCheck | null =>
  check
    ? {
        file: check.file,
        status: check.status,
        log: check.log,
        checkedAt: check.checkedAt,
      }
    : null;

/** Queues the compile check of an uploaded checker or interactor and keeps its state on the problem. */
@Injectable()
export class SourceChecksService {
  constructor(
    private readonly repository: ProblemsRepository,
    @InjectJob(problemJobs.sourceCheck)
    private readonly checks: JobProducer<SourceCheckJob>,
  ) {}

  /** After the write that made `dataVersion` changed this file: a fresh check is queued, or the old state dropped. */
  async afterFileChange(
    problemId: string,
    changed: DataFileKind,
    { data, dataVersion }: { data: ProblemData; dataVersion: number },
  ): Promise<void> {
    const kind = checkedKindOf(changed);
    if (!isChecked(kind)) return;
    const file = data[kind];
    if (!file || !compilesAlone(kind, data))
      return this.repository.setSourceCheck(problemId, kind, null);
    const pending: SourceCheck = {
      file,
      status: 'pending',
      log: '',
      checkedAt: null,
      dataVersion,
    };
    await this.repository.setSourceCheck(problemId, kind, pending);
    // The file is stored, so a queue that is down must not fail the upload.
    if (!(await this.checks.enqueue({ problemId, kind, file, dataVersion })))
      await this.repository.setSourceCheck(problemId, kind, {
        ...pending,
        status: 'unavailable',
        log: 'the compile check could not be queued',
        checkedAt: new Date(),
      });
  }

  async of(problemId: string): Promise<SourceChecks> {
    const checks = await this.repository.sourceChecksOf(problemId);
    return {
      customChecker: shownCheck(checks?.customChecker),
      customGrader: shownCheck(checks?.customGrader),
    };
  }
}
