import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, RequirePermission } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { BulkVisibilityDto } from './dto/bulk-visibility.dto';
import { BulkVisibilityResponse } from './dto/bulk-visibility.response';
import { ProblemBulkVisibilityService } from './problem-bulk-visibility.service';

@ApiTags('Problem editing')
@Controller('api/internal/problems/bulk')
export class ProblemBulkVisibilityController {
  constructor(private readonly bulk: ProblemBulkVisibilityService) {}

  /**
   * Publish or unpublish problems in bulk
   *
   * @remarks
   * Requires `judge.change_public_visibility` and edit rights on each problem.
   * Applies `isPublic` as `PATCH /problems/{code}` does. `setDateToNow` also
   * needs `judge.edit_all_problem`. A refused problem is reported as `failed`
   * with its error code (`internal_error` if unexpected) and does not stop the
   * others. Limited to 20 runs per hour (429 `rate_limited`).
   */
  @RequirePermission('judge.change_public_visibility')
  @Post('visibility')
  @HttpCode(200)
  visibility(
    @CurrentAuth() auth: AuthContext,
    @Body() body: BulkVisibilityDto,
  ): Promise<BulkVisibilityResponse> {
    return this.bulk.run(auth.principal, body);
  }
}
