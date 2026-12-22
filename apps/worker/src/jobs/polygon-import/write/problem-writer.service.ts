import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { isDocumentTooLarge, isDuplicateKey } from '@libs/common';
import { dataFileNamesOf } from '@libs/database';
import type { Problem } from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import type { ClientSession, Connection } from 'mongoose';
import { ActivePrincipalRepository } from '../../active-principal.repository';
import {
  assertImportable,
  assertSyncRequester,
  codeTaken,
} from '../check/check-target';
import { ImportTargetRepository } from '../check/import-target.repository';
import { PolygonImportError } from '../polygon-import.error';
import type {
  AppliedImport,
  ImportedProblem,
  ImportTarget,
} from '../polygon-import.types';
import { importRevision } from './import-revision';
import { ImportedProblemRepository } from './imported-problem.repository';
import { NewProblemCatalogRepository } from './new-problem-catalog.repository';
import { linkChanges } from './polygon-link-fields';
import type { SyncedPackage } from './polygon-link-fields';
import {
  newProblem,
  sourceCheckPaths,
  unchangedSinceQueued,
  updatedFields,
  versionAfter,
} from './problem-fields';

interface WriteInput {
  jobId: string;
  imported: ImportedProblem;
  target: ImportTarget;
}

interface WrittenProblem {
  problemId: string;
  after: Partial<Problem>;
  dataVersion: number;
}

/** The code of the other problem is not told: the requester may not be allowed to see it. */
const alreadyLinkedElsewhere = (job: PolygonImportJob) =>
  new PolygonImportError(
    `Polygon problem ${job.polygon?.problemId} is already linked to another QHHOJ problem`,
    'polygon_already_linked',
  );

/** The link records the package's own settings, not the ones a sync kept. */
const syncedPackageOf = (imported: ImportedProblem): SyncedPackage => ({
  title: imported.name,
  settings: imported.settings,
  now: new Date(),
});

/** Writes the problem, its Polygon link and its revision in one transaction. */
@Injectable()
export class ProblemWriter {
  constructor(
    private readonly targets: ImportTargetRepository,
    private readonly principals: ActivePrincipalRepository,
    private readonly catalog: NewProblemCatalogRepository,
    private readonly problems: ImportedProblemRepository,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * Mongoose may run the callback again on a transient error, so nothing here
   * touches files. The caller does that.
   */
  async write(
    job: PolygonImportJob,
    input: WriteInput,
  ): Promise<AppliedImport> {
    try {
      return await this.connection.transaction((session) =>
        this.writeOnce(job, input, session),
      );
    } catch (error) {
      if (isDuplicateKey(error, 'code')) throw codeTaken(job);
      if (isDuplicateKey(error, 'polygonLink.problemId'))
        throw alreadyLinkedElsewhere(job);
      if (isDocumentTooLarge(error))
        throw new PolygonImportError('the test data is too large');
      throw error;
    }
  }

  /** The target is checked again: it may have changed since the package was opened. */
  private async writeOnce(
    job: PolygonImportJob,
    { jobId, imported, target }: WriteInput,
    session: ClientSession,
  ): Promise<AppliedImport> {
    const existing = await this.targets.find(job, session);
    assertImportable(job, existing);
    if (await this.targets.isLinkedElsewhere(job, session))
      throw alreadyLinkedElsewhere(job);
    if (existing && job.polygon?.purpose === 'sync')
      assertSyncRequester(
        await this.principals.find(job.requesterId),
        existing,
      );
    const before = existing?.toObject();
    const { problemId, after, dataVersion } =
      existing && before
        ? await this.update(
            job,
            { problemId: existing._id, before, imported, target },
            session,
          )
        : await this.create(job, imported, session);
    const previousFiles = before?.data ? dataFileNamesOf(before.data) : [];
    const { localEdits } = imported;
    const importRun = { jobId, dataVersion, previousFiles, localEdits };
    await this.problems.addRevision(
      importRevision(job, { problemId, before, after, imported, importRun }),
      session,
    );
    return { problemId, dataVersion, previousFiles };
  }

  /** An edit that landed since the import was queued fails it instead of being overwritten. */
  private async update(
    job: PolygonImportJob,
    {
      problemId,
      before,
      imported,
      target,
    }: Omit<WriteInput, 'jobId'> & { problemId: string; before: Problem },
    session: ClientSession,
  ): Promise<WrittenProblem> {
    const changes = updatedFields(job, imported, before);
    const dataVersion = versionAfter(target);
    const isUpdated = await this.problems.update(
      unchangedSinceQueued(job, problemId, target),
      {
        ...changes,
        ...linkChanges(job, syncedPackageOf(imported)),
        ...sourceCheckPaths(imported, dataVersion),
      },
      session,
    );
    if (!isUpdated)
      throw new PolygonImportError(
        'the problem changed while the package was importing, try again',
        'problem_changed',
      );
    return { problemId, after: { ...before, ...changes }, dataVersion };
  }

  private async create(
    job: PolygonImportJob,
    imported: ImportedProblem,
    session: ClientSession,
  ): Promise<WrittenProblem> {
    const created = {
      ...newProblem(job, imported, syncedPackageOf(imported)),
      ...(await this.catalog.find(job, session)),
    };
    const problemId = await this.problems.create(created, session);
    return { problemId, after: created, dataVersion: created.dataVersion };
  }
}
