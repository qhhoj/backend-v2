import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DATA_EXPORT_STATES, type DataExportState } from '@libs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  Matches,
} from 'class-validator';
import { PROBLEM_GLOB_PATTERN } from '@libs/contests';
import { SUBMISSION_RESULTS } from '@libs/database';
import type { SubmissionResult } from '@libs/database';

export class PrepareDataDto {
  /** Glob on problem codes that limits the submissions; default `*`. */
  @IsOptional() @Matches(PROBLEM_GLOB_PATTERN) problemGlob?: string;
  /**
   * Keep only submissions with these results; empty or absent keeps every
   * result.
   */
  @ApiPropertyOptional({
    enum: SUBMISSION_RESULTS,
    enumName: 'SubmissionResult',
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SUBMISSION_RESULTS.length)
  @IsIn(SUBMISSION_RESULTS, { each: true })
  results?: SubmissionResult[];
}

export class ContestDataStatusResponse {
  /** Whether the zip is not prepared, being prepared or ready. */
  @ApiProperty({ enum: DATA_EXPORT_STATES })
  state!: DataExportState;
  /** When the last prepare was requested. */
  preparedAt!: string | null;
  /** When the zip on disk was written. */
  readyAt!: string | null;
  /** Zip size in bytes; null when none exists. */
  size!: number | null;
  /** Null when a prepare is allowed now. */
  nextPrepareAt!: string | null;
}
