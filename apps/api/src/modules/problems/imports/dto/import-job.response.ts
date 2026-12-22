import {
  CHECKERS,
  POLYGON_SYNC_PURPOSES,
  POLYGON_SYNC_STEPS,
  SYNCED_SETTINGS,
} from '@libs/database';
import type {
  Checker,
  PolygonSyncPurpose,
  PolygonSyncStep,
  SyncedSetting,
} from '@libs/database';
import { IMPORT_STEPS, POLYGON_IMPORT_ERROR_CODES } from '@libs/problems';
import type {
  ImportErrorParams,
  ImportStep,
  PolygonImportErrorCode,
} from '@libs/problems';
import { ApiProperty } from '@nestjs/swagger';
import {
  ApiImportErrorCode,
  ApiImportErrorParams,
} from './import-error.decorators';

/** A limit as Polygon gives it and as stored: clamped to the editor's range, or the local value a sync kept. */
export class ClampedLimitResponse {
  polygon!: number;
  applied!: number;
}

/** How the package was converted: what to check against Polygon before a contest. */
export class ImportSummaryResponse {
  /**
   * The package's checker (`std::wcmp.cpp`, or a custom checker's source path);
   * null for an interactive problem without one.
   */
  polygonChecker!: string | null;
  /**
   * What judges answers: `standard` (hcmp) or `bridged` (the package's own
   * testlib checker), or the checker a sync kept; an interactive problem runs
   * it on what the interactor wrote.
   */
  @ApiProperty({ enum: CHECKERS, enumName: 'Checker' })
  checker!: Checker;
  interactive!: boolean;
  /**
   * An interactive problem whose checker is not run, because a sync kept a
   * local grader where the interactor alone decides.
   */
  checkerIgnored!: boolean;
  /** Distinct tests. */
  tests!: number;
  /** Judged cases, dependency copies counted. */
  cases!: number;
  batches!: number;
  /** Seconds. */
  timeLimit!: ClampedLimitResponse;
  /** KiB. */
  memoryLimit!: ClampedLimitResponse;
}

/** The import committed, then a file step failed: the problem exists and a sync (or a data upload) repairs it. */
export class ImportAttentionResponse {
  /** Always `imported_needs_attention`. */
  @ApiProperty({
    enum: POLYGON_IMPORT_ERROR_CODES,
    enumName: 'PolygonImportErrorCode',
  })
  code!: PolygonImportErrorCode;
  @ApiImportErrorParams()
  params!: ImportErrorParams;
  /** What failed, in English. */
  message!: string;
}

/**
 * What a sync did with the settings a setter may edit on QHHOJ (`checker`:
 * type, arguments and source; `grader`: grader, arguments, interactor and
 * header). Settings the package leaves as they are appear in neither list.
 */
export class LocalEditsResponse {
  /** Edited on QHHOJ since the last import: the problem keeps its value. */
  @ApiProperty({
    enum: SYNCED_SETTINGS,
    enumName: 'SyncedSetting',
    isArray: true,
  })
  kept!: SyncedSetting[];
  /** Took the package's value: changed on Polygon, or a local edit overwritten on request. */
  @ApiProperty({
    enum: SYNCED_SETTINGS,
    enumName: 'SyncedSetting',
    isArray: true,
  })
  updated!: SyncedSetting[];
}

/** The imported problem, once the job completed. */
export class ImportResultResponse {
  /** Id of the created or updated problem. */
  problemId!: string;
  /** Its code. */
  code!: string;
  /** Null for jobs from before it was recorded and for a sync another sync had already applied. */
  summary!: ImportSummaryResponse | null;
  /** Syncs only; null for a first import and for jobs from before it was recorded. */
  localEdits!: LocalEditsResponse | null;
  /** Set when the problem was imported but needs a repair. */
  attention!: ImportAttentionResponse | null;
}

/**
 * Where a running job is; `done`/`total` count downloaded bytes while
 * `downloading` (`total` null when Polygon sent no size) and are null for the
 * other steps.
 */
export class ImportProgressResponse {
  @ApiProperty({
    enum: ['downloading', 'statements', 'generating', 'tests'],
  })
  step!: 'downloading' | 'statements' | 'generating' | 'tests';
  done!: number | null;
  total!: number | null;
}

export class ImportJobResponse {
  /** Job id. */
  id!: string;
  /** Code of the problem the job creates or updates. */
  code!: string;
  @ApiProperty({ enum: ['create', 'update'] })
  mode!: 'create' | 'update';
  /** `link` (a first import from a Polygon link), `sync`, or null for an uploaded package. */
  @ApiProperty({
    enum: POLYGON_SYNC_PURPOSES,
    enumName: 'PolygonSyncPurpose',
    nullable: true,
  })
  purpose!: PolygonSyncPurpose | null;
  /**
   * BullMQ state: waiting | active | completed | failed | delayed (waiting for
   * its retry) | prioritized (an automatic sync).
   */
  state!: string;
  /**
   * Step for a progress display: queued, then downloading (Polygon imports
   * only), statements, generating (the tests of a Polygon standard package, on
   * a judge), tests, and done or failed. Only a running job shows a progress
   * step.
   */
  @ApiProperty({ enum: IMPORT_STEPS })
  step!: ImportStep;
  /** Progress of the running step; null unless the job runs. */
  progress!: ImportProgressResponse | null;
  /** 1-based place in the queue while the job waits (1: next); null otherwise. */
  queuePosition!: number | null;
  /** The imported problem; null until the job completes. */
  result!: ImportResultResponse | null;
  /** Only an import error written for the requester; any other failure is "Import failed". Null unless failed. */
  error!: string | null;
  @ApiImportErrorCode()
  errorCode!: PolygonImportErrorCode | null;
  @ApiImportErrorParams()
  errorParams!: ImportErrorParams | null;
  /**
   * The same request may pass later (Polygon or the judges were out, the
   * problem changed meanwhile): offer "try again". False for failures the
   * options or the package must fix.
   */
  retryable!: boolean;
  /**
   * Where a failed job stopped: `checking` (before any work), a progress step,
   * `saving` (the database write) or `finishing` (data files after the write);
   * null unless failed, and for jobs that failed before it was recorded.
   */
  @ApiProperty({
    enum: POLYGON_SYNC_STEPS,
    enumName: 'PolygonSyncStep',
    nullable: true,
  })
  failedStep!: PolygonSyncStep | null;
  /** When it was queued. */
  createdAt!: Date;
  /** When it ended; null while queued or running. */
  finishedAt!: Date | null;
}
