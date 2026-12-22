import type {
  ProblemTranslation,
  SyncedSettingFingerprints,
} from '@libs/database';
import type { LocalEdits, XmlElement } from '@libs/problems';
import type { SyncedValues } from './read/local-edits';
import type { PackageSources } from './read/package-sources';
import type { PolygonAssets } from './read/polygon-assets';
import type { TestPlan } from './read/polygon-tests';

/** The queued job's id and when it was queued. */
export interface ImportRun {
  id: string;
  queuedAt: Date;
}

/**
 * A sync's view of the settings a setter may edit: the problem's values, and
 * what the last import recorded to compare them with.
 */
export interface TargetSettings {
  values: SyncedValues;
  /** The link's record; null on links written before it existed. */
  imported: SyncedSettingFingerprints | null;
  /** Fields the revisions since the last import changed; read only when `imported` is null. */
  revisedFields: string[];
}

/** What the job found at its start; null when the problem does not exist yet. */
export type ImportTarget = {
  dataVersion: number;
  dataBytes: number;
  storageOrganizationId: string | null;
  /** Syncs only: the local settings it may keep (see `TargetSettings`). */
  settings: TargetSettings | null;
} | null;

/** What the import writes to the problem. */
export interface ImportedProblem extends SyncedValues {
  name: string;
  description: string;
  descriptionHtml: string;
  translations: ProblemTranslation[];
  /**
   * The editorial: null removes it, absent leaves the problem's own untouched
   * (an update that does not import the tutorial).
   */
  solution?: { content: string; contentHtml: string } | null;
  /** The package's own editable settings, recorded on the link (kept local values never are). */
  settings: SyncedSettingFingerprints;
  /** A sync's report of the settings it kept and updated; null on other imports. */
  localEdits: LocalEdits | null;
}

/** A package that was read in full, and nothing of it written yet except its images. */
export interface ReadPackage {
  /** problem.xml, for the plan of a standard package's generation. */
  root: XmlElement;
  plan: TestPlan;
  assets: PolygonAssets;
  sources: PackageSources;
  /** init.yml; null when the problem needs none. */
  yaml: string | null;
  imported: ImportedProblem;
}

/** What the commit left for the data files to follow. */
export interface AppliedImport {
  problemId: string;
  /**
   * Data files the previous configuration named. The caller removes those that
   * the new one does not use.
   */
  previousFiles: string[];
  /** The problem's `dataVersion` after the import; the caller stamps the data directory with it. */
  dataVersion: number;
}

/** An import that an earlier delivery of the same job committed, with the settings it stored. */
export interface CommittedImport {
  applied: AppliedImport;
  values: SyncedValues;
  localEdits: LocalEdits | null;
}
