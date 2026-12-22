import { ApiProperty } from '@nestjs/swagger';
import { BULK_OUTCOMES } from '../../../shared/dto/bulk-outcome';
import type { BulkOutcome } from '../../../shared/dto/bulk-outcome';

export class BulkVisibilityResultResponse {
  /** The problem code from the request. */
  code!: string;
  /**
   * `done` when the problem changed, `unchanged` when it already had that
   * visibility (and date), `failed` when the edit was refused.
   */
  @ApiProperty({
    enum: BULK_OUTCOMES,
    enumName: 'BulkVisibilityOutcome',
  })
  outcome!: BulkOutcome;
  /** Set when failed: the error code the single-problem PATCH would answer (`not_found`, `forbidden`, ...). */
  reason?: string;
}

export class BulkVisibilityResponse {
  /** One entry per requested code, in request order. */
  results!: BulkVisibilityResultResponse[];
  /** Number of problems changed. */
  done!: number;
  /** Number of problems refused. */
  failed!: number;
}
