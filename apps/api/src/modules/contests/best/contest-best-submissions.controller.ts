import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse } from '@libs/common';
import type { Paginated } from '@libs/common';
import { BestSubmissionsQueryDto } from '../../submissions/best/dto/best-submissions.dto';
import { SubmissionListItemResponse } from '../../submissions/core/dto/submission-list.response';
import { ContestProblemParamsDto } from '../core/dto/contest-params.dto';
import { ContestBestSubmissionsService } from './contest-best-submissions.service';

@ApiTags('Contests')
@Controller('api/internal/contests')
export class ContestBestSubmissionsController {
  constructor(private readonly best: ContestBestSubmissionsService) {}

  /**
   * List the best submission of each user on a contest problem
   *
   * @remarks
   * Public for visible contests. Ordered by most points, then less time, less
   * memory and the earlier submission (`pageSize` 1-100, default 50). Editors
   * and viewers of the contest submission list get everyone's rows; others get
   * only their own. Submissions from the freeze on are hidden while the ranking
   * is frozen. 403 `forbidden` without the full ranking and problem list, and
   * 404 `not_found` for an unknown problem.
   */
  @Public()
  @ApiPaginatedResponse(SubmissionListItemResponse)
  @Get(':key/problems/:code/best-submissions')
  list(
    @Param() { key, code }: ContestProblemParamsDto,
    @Query() query: BestSubmissionsQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<Paginated<SubmissionListItemResponse>> {
    return this.best.list(optionalPrincipal(auth), { key, code }, query);
  }
}
