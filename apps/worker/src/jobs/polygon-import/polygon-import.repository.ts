import type { AnnouncedProblem } from '@libs/community';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { buildPrincipal, hasPermission, permissionsOf } from '@libs/auth';
import type { Permission, Principal } from '@libs/auth';
import { isDocumentTooLarge, isDuplicateKey } from '@libs/common';
import {
  dataFileNamesOf,
  dataVersionIs,
  emptyProblemData,
  Group,
  Language,
  Problem,
  PolygonSyncRun,
  ProblemGroup,
  ProblemType,
  PROBLEM_LIMITS,
  Revision,
  User,
  uuidStr,
} from '@libs/database';
import type {
  ImportRunRecord,
  ProblemData,
  ProblemTranslation,
  SyncedSettingFingerprints,
} from '@libs/database';
import {
  chargedOrganization,
  dataChanges,
  fieldDiff,
  POLYGON_SYNC_PERMISSION,
  ProblemAccess,
} from '@libs/problems';
import type { LocalEdits, PolygonImportJob } from '@libs/problems';
import type { ClientSession, Connection, Model } from 'mongoose';
import { PolygonImportError } from './polygon-import.error';
import type { ImportFailure } from './import-failure';
import { importedSourceChecks } from './import-source-checks';
import type { SyncedValues } from './local-edits';
import {
  importComment,
  linkChanges,
  linkSummary,
  newLink,
} from './polygon-link-fields';
import type { SyncedPackage } from './polygon-link-fields';

export interface ImportedProblem {
  name: string;
  description: string;
  descriptionHtml: string;
  translations: ProblemTranslation[];
  /** The editorial: null removes it, absent leaves the problem's own untouched (an update that does not import the tutorial). */
  solution?: { content: string; contentHtml: string } | null;
  timeLimit: number;
  memoryLimit: number;
  partial: boolean;
  data: ProblemData;
  /** The package's own editable settings, recorded on the link (kept local values never are). */
  settings: SyncedSettingFingerprints;
  /** A sync's report of the settings it kept and updated; null on other imports. */
  localEdits: LocalEdits | null;
}

/** A sync's view of the settings a setter may edit: the problem's values, and what the last import recorded to compare them with. */
export interface TargetSettings {
  values: SyncedValues;
  /** The link's record; null on links written before it existed. */
  imported: SyncedSettingFingerprints | null;
  /** Fields the revisions since the last import changed; read only when `imported` is null. */
  revisedFields: string[];
}

/** What the job found when it started, `null` when the problem does not exist yet: its data version for the compare-and-set, the test data bytes a package replaces and the organization whose storage meters a download into it (`chargedOrganization`, null when unmetered). */
export type ImportTarget = {
  dataVersion: number;
  dataBytes: number;
  storageOrganizationId: string | null;
  /** Syncs only: the local settings it may keep (see `TargetSettings`). */
  settings: TargetSettings | null;
} | null;

export interface AppliedImport {
  problemId: string;
  /** Data files the previous configuration named; the caller removes those the new one no longer uses. */
  previousFiles: string[];
  /** The problem's `dataVersion` after the import; the caller stamps the data directory with it. */
  dataVersion: number;
}

/** The queued job's id and when it was queued. */
export interface ImportRun {
  id: string;
  queuedAt: Date;
}

/** An import that an earlier delivery of the same job committed, with the settings it stored. */
export interface CommittedImport {
  applied: AppliedImport;
  values: SyncedValues;
  localEdits: LocalEdits | null;
}

const FULL_MARKUP_PERMISSION: Permission = 'judge.problem_full_markup';

/** A sync runs as the requester (auto-sync: the user who switched it on, long after), so the api's rule is read again on every run: active, `judge.sync_polygon_problem`, and still allowed to edit the problem (`ProblemAccess.canEdit`, the lib rule the api's test data routes use). A refusal is recorded on the link like any failed sync. */
function assertSyncRequester(
  requester: Principal | null,
  problem: Problem,
): void {
  if (
    !requester ||
    !hasPermission(requester, POLYGON_SYNC_PERMISSION) ||
    !ProblemAccess.canEdit(requester, ProblemAccess.accessView(problem))
  )
    throw new PolygonImportError(
      'the requesting user may no longer sync this problem',
      'requester_forbidden',
    );
}

const valuesOf = (problem: Problem): SyncedValues => ({
  timeLimit: problem.timeLimit,
  memoryLimit: problem.memoryLimit,
  partial: problem.partial,
  data: problem.data ?? emptyProblemData(),
});

const definedOnly = <Fields extends object>(fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Fields;

const ANNOUNCED_FIELDS = {
  code: 1,
  name: 1,
  description: 1,
  timeLimit: 1,
  memoryLimit: 1,
  points: 1,
};

/** The revision's view of a problem: editable source only, never rendered HTML. */
const summaryOf = (problem: Partial<Problem>) => ({
  name: problem.name,
  description: problem.description,
  translations: problem.translations?.map(
    ({ language, name, description }) => ({ language, name, description }),
  ),
  editorial: problem.solution?.content ?? null,
  timeLimit: problem.timeLimit,
  memoryLimit: problem.memoryLimit,
  partial: problem.partial,
  points: problem.points,
  groupId: problem.groupId && uuidStr(problem.groupId),
  typeIds: problem.typeIds?.map(uuidStr),
  allowedLanguages: problem.allowedLanguages?.map(uuidStr),
  authors: problem.authors?.map(uuidStr),
  curators: problem.curators?.map(uuidStr),
});

/** An update of an existing problem: the problem before, the imported fields, and the other `$set` paths (the link, the compile checks of the sources it wrote). */
interface ProblemUpdate {
  problemId: string;
  before: Problem;
  statement: StatementFields;
  otherPaths: Record<string, unknown>;
  target: ImportTarget;
}

interface ApplyInput {
  jobId: string;
  imported: ImportedProblem;
  target: ImportTarget;
}

interface WrittenProblem {
  problemId: string;
  after: Partial<Problem>;
  dataVersion: number;
}

/** The imported statement, limits and data; a re-import with a tutorial keeps the editorial's publication state (it is never un-published), one without a tutorial removes the editorial; an absent `solution` leaves it as it is. */
function statementFields(
  imported: ImportedProblem,
  before: Problem | undefined,
) {
  return {
    name: imported.name,
    description: imported.description,
    descriptionHtml: imported.descriptionHtml,
    // Imported text renders sanitized and stays untrusted, whoever started the import.
    isDescriptionMarkupTrusted: false,
    translations: imported.translations.map((translation) => ({
      ...translation,
      isMarkupTrusted: false,
    })),
    timeLimit: imported.timeLimit,
    memoryLimit: imported.memoryLimit,
    partial: imported.partial,
    data: imported.data,
    solution: imported.solution && {
      isPublic: false,
      publishOn: new Date(),
      authors: [],
      ...before?.solution,
      ...imported.solution,
    },
  };
}
type StatementFields = ReturnType<typeof statementFields>;

/** An empty list means "not given", like an absent one. */
const nonEmpty = <Item>(list?: Item[]) => (list?.length ? list : undefined);

/** The catalog fields the job names; an update keeps the rest. */
const requestedCatalog = (job: PolygonImportJob) =>
  definedOnly({
    groupId: job.groupId,
    typeIds: nonEmpty(job.typeIds),
    points: job.points,
    authors: nonEmpty(job.authors),
    curators: nonEmpty(job.curators),
  });

/** The editor's compare-and-set on `dataVersion`; a sync also needs the link it was queued for, and the limits it decided to keep or replace (the editor saves them without a data version). */
const unchangedSinceQueued = (
  job: PolygonImportJob,
  problemId: string,
  target: ImportTarget,
) => ({
  _id: problemId,
  code: job.code,
  dataVersion: dataVersionIs(target?.dataVersion ?? 0),
  ...(job.polygon?.purpose === 'sync' && {
    'polygonLink.problemId': job.polygon.problemId,
  }),
  ...(target?.settings && {
    timeLimit: target.settings.values.timeLimit,
    memoryLimit: target.settings.values.memoryLimit,
    partial: target.settings.values.partial,
  }),
});

/** The `dataVersion` a create writes, and the one an update of `target` leaves. */
const FIRST_DATA_VERSION = 1;
const versionAfter = (target: ImportTarget): number =>
  (target?.dataVersion ?? 0) + 1;

/** `$set` paths of the compile checks the import resets (see `importedSourceChecks`). */
const sourceCheckPaths = (imported: ImportedProblem, dataVersion: number) =>
  Object.fromEntries(
    Object.entries(importedSourceChecks(imported, dataVersion)).map(
      ([kind, check]) => [`sourceChecks.${kind}`, check],
    ),
  );

/** The code of the other problem is not told: the requester may not be allowed to see it. */
const alreadyLinkedElsewhere = (job: PolygonImportJob) =>
  new PolygonImportError(
    `Polygon problem ${job.polygon?.problemId} is already linked to another QHHOJ problem`,
    'polygon_already_linked',
  );

const notImportable = (message: string) =>
  new PolygonImportError(message, 'problem_not_importable');

const codeTaken = (job: PolygonImportJob) =>
  new PolygonImportError(
    `problem with code ${job.code} already exists`,
    'problem_code_taken',
  );

/** An update finds its problem by id (a rename may have given its code to another problem); jobs queued before `problemId` existed, and creates, go by code. */
function targetFilter(
  job: PolygonImportJob,
): { _id: string } | { code: string } {
  return job.mode === 'update' && job.problemId
    ? { _id: job.problemId }
    : { code: job.code };
}

@Injectable()
export class PolygonImportRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(Revision.name) private readonly revisions: Model<Revision>,
    @InjectModel(PolygonSyncRun.name)
    private readonly runs: Model<PolygonSyncRun>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Group.name) private readonly groups: Model<Group>,
    @InjectModel(ProblemGroup.name)
    private readonly problemGroups: Model<ProblemGroup>,
    @InjectModel(ProblemType.name)
    private readonly problemTypes: Model<ProblemType>,
    @InjectModel(Language.name) private readonly languages: Model<Language>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** Recompute-and-set after an import wrote the data files. */
  async setDataBytes(problemId: string, bytes: number): Promise<void> {
    await this.problems
      .updateOne({ _id: problemId }, { $set: { dataBytes: bytes } })
      .exec();
  }

  /** Cheap pre-check so a wrong mode fails before any file is written; `apply` checks again inside the transaction. Deliberately S: `findOne({ code })` sees deleted and tombstoned problems, so their codes stay taken. */
  async resolveTarget(job: PolygonImportJob): Promise<ImportTarget> {
    const existing = await this.problems
      .findOne(targetFilter(job))
      .select('+data')
      .exec();
    this.checkTarget(job, existing);
    this.checkLink(job, existing);
    if (!existing) return null;
    const requester = job.polygon
      ? await this.activePrincipal(job.requesterId)
      : null;
    if (job.polygon?.purpose === 'sync')
      assertSyncRequester(requester, existing);
    if (
      job.expectedDataVersion !== undefined &&
      existing.dataVersion !== job.expectedDataVersion
    )
      throw new PolygonImportError(
        'Test data changed since the import was queued',
        'problem_changed',
      );
    return {
      dataVersion: existing.dataVersion,
      dataBytes: existing.dataBytes ?? 0,
      storageOrganizationId: chargedOrganization(
        { isSuperuser: requester?.isSuperuser ?? false },
        ProblemAccess.accessView(existing),
      ),
      settings:
        job.polygon?.purpose === 'sync'
          ? await this.settingsOf(existing._id, existing.toObject())
          : null,
    };
  }

  /** The values come from the problem as loaded; the revisions are read only for a link without the record. */
  private async settingsOf(
    problemId: string,
    problem: Problem,
  ): Promise<TargetSettings> {
    const imported = problem.polygonLink?.importedSettings ?? null;
    return {
      values: valuesOf(problem),
      imported,
      revisedFields: imported
        ? []
        : await this.fieldsRevisedSinceImport(problemId),
    };
  }

  /** Every field a revision after the problem's newest `import` revision changed (any revision at all when it has none). */
  private async fieldsRevisedSinceImport(problemId: string): Promise<string[]> {
    const scope = { entity: 'problem', entityId: problemId };
    const lastImport = await this.revisions
      .findOne({ ...scope, action: 'import' }, { createdAt: 1 })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec();
    const later = await this.revisions
      .find(
        {
          ...scope,
          action: { $ne: 'import' },
          ...(lastImport && { createdAt: { $gt: lastImport.createdAt } }),
        },
        { changes: 1 },
      )
      .lean()
      .exec();
    return later.flatMap(({ changes }) => Object.keys(changes ?? {}));
  }

  /** A sync queued while another sync of the same package was pending finds that one finished ok after it was queued (its history row): it has nothing to do. The problem's id then, else null. */
  async syncedMeanwhile(
    job: PolygonImportJob,
    queuedAt: Date,
  ): Promise<string | null> {
    if (job.polygon?.purpose !== 'sync') return null;
    const problem = await this.problems
      .findOne(
        {
          ...targetFilter(job),
          deletedAt: null,
          'polygonLink.problemId': job.polygon.problemId,
          'polygonLink.packageId': job.polygon.packageId,
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    if (!problem) return null;
    const landed = await this.runs
      .exists({
        problem: problem._id,
        packageId: job.polygon.packageId,
        result: 'ok',
        createdAt: { $gt: queuedAt },
      })
      .exec();
    return landed ? uuidStr(problem._id) : null;
  }

  /** What an earlier delivery of this job committed; null when none did. Automatic syncs reuse job
   * ids, so an older run under the same id does not count. */
  async committedBy(
    run: ImportRun,
    job: PolygonImportJob,
  ): Promise<CommittedImport | null> {
    const revision = await this.revisions
      .findOne({
        userId: job.requesterId,
        entity: 'problem',
        action: 'import',
        'importRun.jobId': run.id,
        createdAt: { $gte: run.queuedAt },
      })
      .exec();
    if (!revision?.importRun) return null;
    const problem = await this.problems
      .findById(revision.entityId)
      .select('+data')
      .exec();
    if (!problem) return null;
    const { dataVersion, previousFiles, localEdits } = revision.importRun;
    return {
      applied: { problemId: problem._id, dataVersion, previousFiles },
      values: valuesOf(problem.toObject()),
      localEdits,
    };
  }

  /** A later save, rename or deletion owns the data directory: the import must not write over it. */
  async assertUnchangedSince(
    { problemId, dataVersion }: AppliedImport,
    code: string,
  ): Promise<void> {
    const unchanged = await this.problems
      .exists({ _id: problemId, code, dataVersion, deletedAt: null })
      .exec();
    if (!unchanged)
      throw new PolygonImportError(
        'the problem changed before its data files were written',
        'problem_changed',
      );
  }

  /** The requester as the api would see them now; null when gone or deactivated. */
  private async activePrincipal(userId: string): Promise<Principal | null> {
    const user = await this.users.findById(userId).exec();
    if (!user?.isActive) return null;
    return buildPrincipal(
      user,
      await this.groups.find({ _id: { $in: user.groups } }).exec(),
    );
  }

  /** What the new-problem announcement shows, and the creator's username; null when either is gone. */
  async announcementOf(
    problemId: string,
    requesterId: string,
  ): Promise<{ problem: AnnouncedProblem; username: string } | null> {
    const [problem, requester] = await Promise.all([
      this.problems
        .findById(problemId, ANNOUNCED_FIELDS)
        .lean<AnnouncedProblem>()
        .exec(),
      this.users.findById(requesterId, { username: 1 }).lean().exec(),
    ]);
    return problem && requester
      ? { problem, username: requester.username }
      : null;
  }

  /** The editor's rule: statement text on a full-markup problem needs `judge.problem_full_markup` from the person who started the import. */
  async assertFullMarkupWriter(job: PolygonImportJob): Promise<void> {
    if (!job.isFullMarkup) return;
    const requester = await this.users.findById(job.requesterId).exec();
    const groups = requester
      ? await this.groups.find({ _id: { $in: requester.groups } }).exec()
      : [];
    if (
      !requester?.isActive ||
      (!requester.isSuperuser &&
        !permissionsOf(requester, groups).has(FULL_MARKUP_PERMISSION))
    )
      throw new PolygonImportError(
        `Full markup requires ${FULL_MARKUP_PERMISSION}`,
        'requester_forbidden',
      );
  }

  /** One transaction: statement, translations, editorial and data are replaced, `dataVersion` is bumped with the editor's compare-and-set, and a `revisions` row records the change. Files are the caller's: nothing here touches a volume, because Mongoose may run this callback again on a transient error. */
  async apply(
    job: PolygonImportJob,
    input: ApplyInput,
  ): Promise<AppliedImport> {
    try {
      return await this.connection.transaction((session) =>
        this.writeImportedProblem(job, input, session),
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

  private async writeImportedProblem(
    job: PolygonImportJob,
    { jobId, imported, target }: ApplyInput,
    session: ClientSession,
  ): Promise<AppliedImport> {
    const existing = await this.problems
      .findOne(targetFilter(job))
      .select('+data')
      .session(session)
      .exec();
    this.checkTarget(job, existing);
    this.checkLink(job, existing);
    await this.assertLinkFree(job, session);
    if (existing && job.polygon?.purpose === 'sync')
      assertSyncRequester(
        await this.activePrincipal(job.requesterId),
        existing,
      );
    const before = existing?.toObject();
    const written = await this.writeProblem(
      job,
      { problemId: existing?._id, before, imported, target },
      session,
    );
    const { problemId, dataVersion } = written;
    const previousFiles = before?.data ? dataFileNamesOf(before.data) : [];
    const { localEdits } = imported;
    const importRun = { jobId, dataVersion, previousFiles, localEdits };
    await this.appendImportRevision(
      job,
      { before, written, imported, importRun },
      session,
    );
    return { problemId, dataVersion, previousFiles };
  }

  /** Updates the problem as found (`before`), or creates it; the link records the package's own settings. */
  private writeProblem(
    job: PolygonImportJob,
    {
      problemId,
      before,
      imported,
      target,
    }: {
      problemId: string | undefined;
      before: Problem | undefined;
      imported: ImportedProblem;
      target: ImportTarget;
    },
    session: ClientSession,
  ): Promise<WrittenProblem> {
    const statement = statementFields(imported, before);
    const synced: SyncedPackage = {
      title: imported.name,
      settings: imported.settings,
      now: new Date(),
    };
    if (!problemId || !before)
      return this.insertWithCatalogDefaults(
        job,
        { statement, synced, imported },
        session,
      );
    const otherPaths = {
      ...linkChanges(job, synced),
      ...sourceCheckPaths(imported, versionAfter(target)),
    };
    return this.updateIfDataVersionUnchanged(
      job,
      { problemId, before, statement, otherPaths, target },
      session,
    );
  }

  /** Compare-and-set on the editor's `dataVersion`: an edit that landed meanwhile fails the import instead of being overwritten. */
  private async updateIfDataVersionUnchanged(
    job: PolygonImportJob,
    update: ProblemUpdate,
    session: ClientSession,
  ): Promise<WrittenProblem> {
    const { problemId, before, statement, otherPaths, target } = update;
    const changes = definedOnly({ ...statement, ...requestedCatalog(job) });
    const { matchedCount } = await this.problems
      .updateOne(
        unchangedSinceQueued(job, problemId, target),
        {
          $set: { ...changes, ...otherPaths },
          $inc: { dataVersion: 1 },
        },
        { session },
      )
      .exec();
    if (matchedCount !== 1)
      throw new PolygonImportError(
        'the problem changed while the package was importing, try again',
        'problem_changed',
      );
    return {
      problemId,
      after: { ...before, ...changes },
      dataVersion: versionAfter(target),
    };
  }

  private async insertWithCatalogDefaults(
    job: PolygonImportJob,
    {
      statement,
      synced,
      imported,
    }: {
      statement: StatementFields;
      synced: SyncedPackage;
      imported: ImportedProblem;
    },
    session: ClientSession,
  ): Promise<WrittenProblem> {
    const created = {
      ...definedOnly(statement),
      sourceChecks: {
        customChecker: null,
        customGrader: null,
        ...importedSourceChecks(imported, FIRST_DATA_VERSION),
      },
      code: job.code,
      isFullMarkup: job.isFullMarkup,
      date: new Date(),
      dataVersion: FIRST_DATA_VERSION,
      polygonLink: job.polygon ? newLink(job, job.polygon, synced) : null,
      ...(await this.createCatalog(job, session)),
      ...(job.organizationId && {
        organizations: [job.organizationId],
        isOrganizationPrivate: true,
      }),
    };
    // `create` with a session takes an array.
    const [{ _id: problemId }] = await this.problems.create([created], {
      session,
    });
    return { problemId, after: created, dataVersion: created.dataVersion };
  }

  private async appendImportRevision(
    job: PolygonImportJob,
    {
      before,
      written,
      imported,
      importRun,
    }: {
      before: Problem | undefined;
      written: WrittenProblem;
      imported: ImportedProblem;
      importRun: ImportRunRecord;
    },
    session: ClientSession,
  ): Promise<void> {
    await this.revisions.create(
      [
        {
          entity: 'problem',
          entityId: written.problemId,
          action: 'import',
          userId: job.requesterId,
          changes: {
            ...fieldDiff(summaryOf(before ?? {}), summaryOf(written.after)),
            ...dataChanges(before?.data ?? emptyProblemData(), imported.data),
            ...(job.polygon && {
              polygonLink: {
                before: linkSummary(before?.polygonLink),
                after: {
                  problemId: job.polygon.problemId,
                  revision: job.polygon.revision,
                  packageId: job.polygon.packageId,
                },
              },
            }),
          },
          comment: importComment(job, imported.localEdits?.kept),
          importRun,
        },
      ],
      { session },
    );
  }

  /** Legacy defaults for a new problem: the oldest group and type (UUIDv7 ids sort by creation time), every language offered on problems, the lowest point value. */
  private async createCatalog(job: PolygonImportJob, session: ClientSession) {
    const oldest = async (
      model: Model<ProblemGroup | ProblemType>,
      what: string,
    ) => {
      const row = await model
        .findOne()
        .sort({ _id: 1 })
        .session(session)
        .exec();
      if (!row)
        throw new PolygonImportError(
          `no problem ${what} exists`,
          'catalog_missing',
          { what },
        );
      return row._id;
    };
    return {
      groupId: job.groupId ?? (await oldest(this.problemGroups, 'group')),
      typeIds: nonEmpty(job.typeIds) ?? [
        await oldest(this.problemTypes, 'type'),
      ],
      allowedLanguages: (
        await this.languages
          .find({ includeInProblem: true }, { _id: 1 })
          .session(session)
          .exec()
      ).map((language) => language._id),
      points: job.points ?? PROBLEM_LIMITS.points.min,
      authors: job.authors ?? [],
      curators: job.curators ?? [],
    };
  }

  /** A sync of a problem that was unlinked (or re-linked elsewhere) after it was queued is refused. */
  private checkLink(
    job: PolygonImportJob,
    existing: { polygonLink?: { problemId: number } | null } | null,
  ): void {
    if (
      job.polygon?.purpose === 'sync' &&
      existing?.polygonLink?.problemId !== job.polygon.problemId
    )
      throw new PolygonImportError(
        `the problem is no longer linked to Polygon problem ${job.polygon.problemId}`,
        'problem_unlinked',
      );
  }

  /** Inside the transaction, so two first imports of one Polygon problem cannot both link it (the unique index is the last guard): no other problem, live or in its grace period, may hold the link. */
  private async assertLinkFree(
    job: PolygonImportJob,
    session: ClientSession,
  ): Promise<void> {
    if (job.polygon?.purpose !== 'link') return;
    const holder = await this.problems
      .exists({
        'polygonLink.problemId': job.polygon.problemId,
        code: { $ne: job.code },
        purgedAt: null,
      })
      .session(session)
      .exec();
    if (holder) throw alreadyLinkedElsewhere(job);
  }

  /** A failed sync is recorded on the link it was for; nothing happens when the link is gone or changed meanwhile. */
  async recordSyncFailure(
    job: PolygonImportJob,
    failure: ImportFailure,
  ): Promise<void> {
    if (job.polygon?.purpose !== 'sync') return;
    await this.problems
      .updateOne(
        {
          ...targetFilter(job),
          'polygonLink.problemId': job.polygon.problemId,
        },
        {
          $set: {
            'polygonLink.lastSyncAt': new Date(),
            'polygonLink.lastSyncResult': 'failed',
            'polygonLink.lastSyncError': failure.message,
            'polygonLink.lastSyncErrorCode': failure.code,
            'polygonLink.lastSyncErrorParams': failure.params,
            'polygonLink.lastSyncPackageId': job.polygon.packageId,
          },
        },
      )
      .exec();
  }

  private checkTarget(
    job: PolygonImportJob,
    existing: {
      code: string;
      isFullMarkup: boolean;
      isManuallyManaged: boolean;
      mirrorOf: string | null;
      deletedAt?: Date | null;
    } | null,
  ): void {
    if (existing && existing.code !== job.code && job.mode === 'update')
      throw new PolygonImportError(
        'The problem was renamed since the import was queued',
        'problem_changed',
      );
    if (existing?.deletedAt)
      throw notImportable(`problem with code ${job.code} is deleted`);
    if (job.mode === 'create' && existing) throw codeTaken(job);
    if (job.mode === 'update' && !existing)
      throw new PolygonImportError(
        `problem with code ${job.code} not found`,
        'problem_not_found',
      );
    if (!existing) return;
    if (existing.mirrorOf !== null)
      throw notImportable(
        'a mirror problem takes its test data from the source problem',
      );
    if (existing.isManuallyManaged)
      throw notImportable('the problem is manually managed');
    if (existing.isFullMarkup !== job.isFullMarkup)
      throw notImportable(
        'the problem markup mode changed since the import was queued',
      );
  }
}
