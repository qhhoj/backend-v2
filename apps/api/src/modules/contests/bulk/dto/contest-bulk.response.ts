import { ApiProperty } from '@nestjs/swagger';
import { BULK_OUTCOMES } from '../../../shared/dto/bulk-outcome';
import type { BulkOutcome } from '../../../shared/dto/bulk-outcome';

export class BulkContestResultResponse {
  /** The contest key from the request. */
  key!: string;
  /** `done` when the contest changed, `unchanged` when it already was so, `failed` when the edit was refused. */
  // One shared enum component for every bulk route, so the OpenAPI schema has
  // no copies.
  @ApiProperty({
    enum: BULK_OUTCOMES,
    enumName: 'BulkVisibilityOutcome',
  })
  outcome!: BulkOutcome;
  /**
   * Set when failed: the error code the single-contest PATCH would answer
   * (`not_found`, `forbidden`, `conflict`, ...), or `too_many_tags`.
   */
  reason?: string;
}

export class BulkContestResponse {
  /** One entry per requested key, in request order. */
  results!: BulkContestResultResponse[];
  /** Number of contests changed. */
  done!: number;
  /** Number of contests refused. */
  failed!: number;
}
