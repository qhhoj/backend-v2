import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse } from '@libs/common';
import type { Paginated } from '@libs/common';
import { ProblemCodeParamDto } from '../../problems/core/dto/problem-params.dto';
import { SubmissionListItemResponse } from '../core/dto/submission-list.response';
import { BestSubmissionsService } from './best-submissions.service';
import { BestSubmissionsQueryDto } from './dto/best-submissions.dto';

@ApiTags('Submissions')
@Controller('api/internal/problems')
export class BestSubmissionsController {
  constructor(private readonly best: BestSubmissionsService) {}

  /**
   * List the best submission of each user on a problem
   *
   * @remarks
   * Public. One row per user: their judged submission with the most points,
   * then less time, less memory and earlier time. Rows use the same order
   * (`pageSize` 1-100, default 50). Submissions without points and unlisted or
   * banned users are left out, as are those of contests whose submission list
   * is closed to you. 404 `not_found` for an unknown or invisible problem.
   */
  @Public()
  @ApiPaginatedResponse(SubmissionListItemResponse)
  @Get(':code/best-submissions')
  list(
    @Param() { code }: ProblemCodeParamDto,
    @Query() query: BestSubmissionsQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<Paginated<SubmissionListItemResponse>> {
    return this.best.list(optionalPrincipal(auth), code, query);
  }
}
