import { dataVersionIs } from '@libs/database';
import type { Problem } from '@libs/database';
import type { PolygonImportJob } from '@libs/problems';
import { importedSourceChecks } from '../follow-up/import-source-checks';
import type { ImportedProblem, ImportTarget } from '../polygon-import.types';
import { newLink } from './polygon-link-fields';
import type { SyncedPackage } from './polygon-link-fields';

/** The `dataVersion` a create writes, and the one an update of `target` leaves. */
const FIRST_DATA_VERSION = 1;
export const versionAfter = (target: ImportTarget): number =>
  (target?.dataVersion ?? 0) + 1;

const definedOnly = <Fields extends object>(fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Fields;

/** An empty list means "not given", like an absent one. */
export const nonEmpty = <Item>(list?: Item[]) =>
  list?.length ? list : undefined;

/** The catalog fields the job names; an update keeps the rest. */
const requestedCatalog = (job: PolygonImportJob) => ({
  groupId: job.groupId,
  typeIds: nonEmpty(job.typeIds),
  points: job.points,
  authors: nonEmpty(job.authors),
  curators: nonEmpty(job.curators),
});

/**
 * A re-import with a tutorial never un-publishes the editorial. One without a
 * tutorial removes it, and an absent `solution` leaves it unchanged.
 */
const statementFields = (
  imported: ImportedProblem,
  before: Problem | undefined,
) => ({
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
});

/** The fields of the problem that an update replaces. */
export const updatedFields = (
  job: PolygonImportJob,
  imported: ImportedProblem,
  before: Problem,
) =>
  definedOnly({
    ...statementFields(imported, before),
    ...requestedCatalog(job),
  });

/** `$set` paths of the compile checks the import resets (see `importedSourceChecks`). */
export const sourceCheckPaths = (
  imported: ImportedProblem,
  dataVersion: number,
) =>
  Object.fromEntries(
    Object.entries(importedSourceChecks(imported, dataVersion)).map(
      ([kind, check]) => [`sourceChecks.${kind}`, check],
    ),
  );

/**
 * The editor's compare-and-set on `dataVersion`; a sync also needs the link it
 * was queued for, and the limits it decided to keep or replace (the editor
 * saves them without a data version).
 */
export const unchangedSinceQueued = (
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

/** A new problem without its catalog fields. */
export const newProblem = (
  job: PolygonImportJob,
  imported: ImportedProblem,
  synced: SyncedPackage,
) => ({
  ...definedOnly(statementFields(imported, undefined)),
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
  ...(job.organizationId && {
    organizations: [job.organizationId],
    isOrganizationPrivate: true,
  }),
});
