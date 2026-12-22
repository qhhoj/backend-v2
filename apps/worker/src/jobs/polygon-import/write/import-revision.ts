import { emptyProblemData, uuidStr } from '@libs/database';
import type { ImportRunRecord, Problem, Revision } from '@libs/database';
import { dataChanges, fieldDiff } from '@libs/problems';
import type { PolygonImportJob } from '@libs/problems';
import type { ImportedProblem } from '../polygon-import.types';
import { importComment, linkSummary } from './polygon-link-fields';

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

/** What an import changed, as the problem's history shows it. */
export const importRevision = (
  job: PolygonImportJob,
  {
    problemId,
    before,
    after,
    imported,
    importRun,
  }: {
    problemId: string;
    before: Problem | undefined;
    after: Partial<Problem>;
    imported: ImportedProblem;
    importRun: ImportRunRecord;
  },
): Partial<Revision> => ({
  entity: 'problem',
  entityId: problemId,
  action: 'import',
  userId: job.requesterId,
  changes: {
    ...fieldDiff(summaryOf(before ?? {}), summaryOf(after)),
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
});
