import { emptyProblemData } from '@libs/database';
import type {
  JsonObject,
  ProblemData,
  SyncedSettingFingerprints,
} from '@libs/database';
import type { LocalEdits, PolygonImportJob } from '@libs/problems';
import { fingerprintsOf, mergeLocalEdits } from './local-edits';
import type { LocalSettings, SettingsState, SyncedValues } from './local-edits';
import { hashesOf } from './package-sources';
import type { PackageSources } from './package-sources';
import type { PolygonAssets } from './polygon-assets';
import {
  CHECKER_FILE,
  INTERACTOR_FILE,
  TESTS_ARCHIVE,
} from './polygon-package';
import type { TestPlan } from './polygon-tests';

/** Grader arguments from the tests (file io) and from the assets (interactor points); null when neither has any. */
const joinArgs = (
  first: JsonObject | null,
  second: JsonObject | null,
): JsonObject | null => (first || second ? { ...first, ...second } : null);

const dataOf = (
  assets: PolygonAssets,
  plan: TestPlan,
  sources: PackageSources,
): ProblemData => ({
  ...emptyProblemData(),
  archive: TESTS_ARCHIVE,
  checker: assets.checker,
  checkerArgs: assets.checkerArgs,
  customChecker: assets.checkerSource ? CHECKER_FILE : null,
  grader: assets.grader,
  customGrader: assets.interactorSource ? INTERACTOR_FILE : null,
  helperHeaders: [...sources.helperHeaders.keys()],
  interactiveChecker: Boolean(assets.interactorSource),
  graderArgs: joinArgs(plan.graderArgs, assets.graderArgs),
  cases: plan.cases,
});

/**
 * The package's settings with a sync's local edits kept (see
 * `mergeLocalEdits`); the link records the package's own.
 */
export function packageSettings(
  job: PolygonImportJob,
  {
    assets,
    plan,
    sources,
  }: { assets: PolygonAssets; plan: TestPlan; sources: PackageSources },
  local: LocalSettings | null,
): {
  values: SyncedValues;
  localEdits: LocalEdits | null;
  recorded: SyncedSettingFingerprints;
} {
  const values: SyncedValues = {
    timeLimit: plan.timeLimit,
    memoryLimit: plan.memoryLimit,
    partial: plan.partial,
    data: dataOf(assets, plan, sources),
  };
  const incoming: SettingsState = {
    ...values,
    sourceHashes: hashesOf(sources),
  };
  return local
    ? mergeLocalEdits(incoming, local, job.overwriteLocalEdits === true)
    : { values, localEdits: null, recorded: fingerprintsOf(incoming) };
}
