import { Injectable, Logger } from '@nestjs/common';
import type { AuthContext, Principal } from '@libs/auth';
import { AppError, invalidField, isDocumentTooLarge } from '@libs/common';
import { dataFileNamesOf, emptyProblemData } from '@libs/database';
import type { Problem, ProblemData } from '@libs/database';
import {
  compileInitYaml,
  dataChanges,
  INIT_FILE,
  judgeRefusal,
  listZipEntries,
  ProblemDataError,
  ProblemDataFilesService,
  ZipError,
} from '@libs/problems';
import type { HoldsCode } from '@libs/problems';
import { ProblemDataResponse } from './dto/problem-data.response';
import { maxTestcasesFor } from '../core/dto/limits';
import { ProblemEditPolicyService } from '../editing/problem-edit-policy.service';
import { ProblemsRepository } from '../core/problems.repository';
import type { ProblemDocument } from '../core/problems.repository';
import { RevisionsRepository } from '../../shared/revisions.repository';
import { SourceChecksService } from './source-checks.service';

/** A data write lost to another one that landed first (409 `conflict`). */
export const testDataChanged = () =>
  new AppError('conflict', 409, 'Test data changed meanwhile, reload');

/** Access checks, compile-and-persist and the response shape shared by the data and upload services. */
@Injectable()
export class ProblemDataStore {
  private readonly logger = new Logger(ProblemDataStore.name);

  constructor(
    private readonly policy: ProblemEditPolicyService,
    private readonly repository: ProblemsRepository,
    private readonly revisions: RevisionsRepository,
    private readonly dataFiles: ProblemDataFilesService,
    private readonly sourceChecks: SourceChecksService,
  ) {}

  async recordChange(
    auth: AuthContext,
    problem: ProblemDocument,
    change: { before: ProblemData; after: ProblemData; comment: string },
  ): Promise<void> {
    const { before, after, comment } = change;
    const changes = dataChanges(before, after);
    if (Object.keys(changes).length)
      await this.revisions.append({
        entity: 'problem',
        entityId: problem._id,
        action: 'data',
        userId: auth.principal.userId,
        changes,
        comment,
      });
  }

  /** Data routes need an editable problem (404/403) that is not manually managed (404, legacy `ProblemManagerMixin`). */
  async managedProblem(
    principal: Principal,
    code: string,
  ): Promise<ProblemDocument> {
    const problem = await this.policy.editableProblem(principal, code);
    if (problem.isManuallyManaged)
      throw new AppError('not_found', 404, 'No such problem');
    return problem;
  }

  /** Writes also need a non-mirror: a mirror's cases come from its source problem. */
  async writableProblem(
    principal: Principal,
    code: string,
  ): Promise<ProblemDocument> {
    const problem = await this.managedProblem(principal, code);
    if (problem.mirrorOf !== null)
      throw new AppError(
        'forbidden',
        403,
        'Mirror problems take their test data from the source problem',
      );
    return problem;
  }

  /** Runs a data change under the judge's writing marker (see `ProblemDataFilesService.withDataWrite`); a problem renamed since it was read is the 409 `conflict`, before anything is written. */
  withDataWrite<T>(
    problem: ProblemDocument,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.dataFiles.withDataWrite(problem.code, work, {
      holdsCode: this.holdsCode(problem),
    });
  }

  /** A staged upload path in the problem's directory; a problem renamed since it was read is the 409 `conflict` instead of a directory recreated at its old code. */
  stageUpload(problem: ProblemDocument): Promise<string> {
    return this.dataFiles.stageUpload(problem.code, this.holdsCode(problem));
  }

  private holdsCode(problem: ProblemDocument): HoldsCode {
    return async () =>
      (await this.repository.idByCode(problem.code)) === problem._id;
  }

  /** The last step inside `withDataWrite`: the judges' stamp, then the storage meter, while the directory is still. */
  async finishDataWrite(
    problem: ProblemDocument,
    expected: number,
  ): Promise<void> {
    await this.dataFiles.writeDataVersion(problem.code, expected + 1);
    await this.recordDataBytes(problem);
  }

  /** Logged, not thrown: the data is stored, and an error would refund the credits for it. */
  private async recordDataBytes(problem: ProblemDocument): Promise<void> {
    try {
      await this.repository.setDataBytes(
        problem._id,
        await this.dataFiles.bytesOf(problem.code),
      );
    } catch (error) {
      this.logger.error(
        `dataBytes of ${problem.code} not recorded after the data was stored`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** The stored data as a plain object, with the version to compare-and-set against. `data` is `select: false`, so it is loaded explicitly; the problem from the access check never carries it. */
  async loadData(
    problem: ProblemDocument,
  ): Promise<{ data: ProblemData; version: number }> {
    const loaded = await this.repository.findByCodeWithData(problem.code);
    if (!loaded) throw new AppError('not_found', 404, 'No such problem');
    return {
      data: (loaded.toObject() as Problem).data ?? emptyProblemData(),
      version: loaded.dataVersion,
    };
  }

  /**
   * Mongo first, only over `version`, then init.yml; a 409 (another writer or a rename won) wrote nothing.
   * A configuration or archive problem becomes `feedback`, never an error.
   */
  async compileAndStore(
    problem: ProblemDocument,
    data: ProblemData,
    version: number,
    archivePath?: string,
  ): Promise<{ stored: ProblemData; archiveFiles: string[] }> {
    const { stored, yaml, archiveFiles } = await this.compile(
      problem,
      data,
      archivePath,
    );
    let matched: boolean;
    try {
      matched = await this.repository.updateData(
        problem._id,
        problem.code,
        version,
        stored,
      );
    } catch (error) {
      if (isDocumentTooLarge(error))
        throw invalidField('cases', 'The test data is too large.');
      throw error;
    }
    if (!matched) throw testDataChanged();
    if (yaml === null) await this.dataFiles.removeInit(problem.code);
    else await this.dataFiles.writeInit(problem.code, yaml);
    return { stored, archiveFiles };
  }

  /** A setting the judge refuses (`judgeRefusal`) is a 400 before anything is written. PUT and uploads call it on the merged data; a delete does not, since clearing a field adds nothing and must stay the way out of a stored generator. */
  assertJudgeAccepts(data: ProblemData): void {
    const refusal = judgeRefusal(data);
    if (refusal) throw invalidField(refusal.field, refusal.message);
  }

  /** Drops a file the stored data stopped naming; a name another field still uses (a Polygon helper header, say) is kept. */
  async removeUnreferenced(
    problem: ProblemDocument,
    name: string | null,
    stored: ProblemData,
  ): Promise<void> {
    if (name && !dataFileNamesOf(stored).includes(name))
      await this.dataFiles.removeFile(problem.code, name);
  }

  /** `archivePath` overrides where the archive is read: a staged upload is compiled before it takes its final name. */
  private async compile(
    problem: ProblemDocument,
    data: ProblemData,
    archivePath?: string,
  ) {
    let archiveFiles: string[] = [];
    try {
      if (data.archive)
        archiveFiles = await listZipEntries(
          archivePath ?? this.dataFiles.pathOf(problem.code, data.archive),
        );
      const compiled = compileInitYaml(data, new Set(archiveFiles));
      return {
        stored: { ...data, cases: compiled.cases, feedback: '' },
        yaml: compiled.yaml,
        archiveFiles,
      };
    } catch (error) {
      if (!(error instanceof ProblemDataError || error instanceof ZipError))
        throw error;
      return {
        stored: { ...data, feedback: error.message },
        yaml: null,
        archiveFiles,
      };
    }
  }

  async response(
    principal: Principal,
    problem: ProblemDocument,
    data: ProblemData,
    archiveFiles: string[],
  ): Promise<ProblemDataResponse> {
    return ProblemDataResponse.from(data, {
      archiveFiles,
      hasInit: await this.dataFiles.exists(problem.code, INIT_FILE),
      maxCases: maxTestcasesFor(principal),
      sourceChecks: await this.sourceChecks.of(problem._id),
    });
  }

  /** A missing or corrupt archive lists as empty; the compile step reports it as feedback. */
  async archiveNames(code: string, archive: string): Promise<string[]> {
    try {
      return await listZipEntries(this.dataFiles.pathOf(code, archive));
    } catch (error) {
      if (error instanceof ZipError) return [];
      throw error;
    }
  }
}
