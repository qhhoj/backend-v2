import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse, RateLimitService } from '@libs/common';
import type { Paginated } from '@libs/common';
import {
  SubmissionDetailResponse,
  SubmissionSourceResponse,
} from './dto/submission-detail.response';
import { SubmissionListQueryDto } from './dto/submission-list.dto';
import { SubmissionListItemResponse } from './dto/submission-list.response';
import { SubmissionIdParamDto } from './dto/submission-params.dto';
import { SubmissionStatsResponse } from './dto/submission-stats.response';
import { SubmissionStatsService } from './submission-stats.service';
import {
  VISITOR_DETAIL_LIMIT,
  VISITOR_DETAIL_WINDOW_SECONDS,
  visitorDetailKey,
} from './rate-limits';
import { SubmissionsService } from './submissions.service';

@ApiTags('Submissions')
@Controller('api/internal/submissions')
export class SubmissionsController {
  constructor(
    private readonly submissions: SubmissionsService,
    private readonly stats: SubmissionStatsService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * List submissions visible to the viewer
   *
   * @remarks
   * Public. Returns submissions on problems that you may see, newest first
   * (`pageSize` 1-100, default 50). Filter by `user`, `problem`, `language`,
   * `result` and `status`. Other users' submissions of a contest with a closed
   * list are left out. Only staff can filter by `IE`, `QU`, `P`, `G`, `D` or
   * `SC` (400 `validation_failed`). Submitters still see their submissions to a
   * deleted problem.
   */
  @Public()
  @ApiPaginatedResponse(SubmissionListItemResponse)
  @Get()
  list(
    @Query() query: SubmissionListQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<Paginated<SubmissionListItemResponse>> {
    return this.submissions.list(optionalPrincipal(auth), query);
  }

  /**
   * Get the judging figures shown above the submission list
   *
   * @remarks
   * Public. Returns the submissions judged and accepted today (site time zone),
   * the number of queued or running submissions and the judges online out of all
   * usable judges, counted over what a signed-out viewer may see. Cached for 30
   * seconds.
   */
  // Declared before `:id`, which would take `stats` for an id.
  @Public()
  @Get('stats')
  statistics(): Promise<SubmissionStatsResponse> {
    return this.stats.stats();
  }

  /**
   * Get a submission with its judging details
   *
   * @remarks
   * Public for anyone who may see the problem. Returns the verdict, points and
   * the test cases that `testcaseResultVisibility` allows. `sourceAccess` says
   * whether you may read the source, which also gates feedback, output and the
   * compile log. `viewer` says whether you may abort, rejudge or reject.
   * Errors: 404 `not_found`, 403 `contest_running`. Visitors get 300 requests
   * per minute (429 `rate_limited`).
   */
  @Public()
  @Get(':id')
  async detail(
    @Param() { id }: SubmissionIdParamDto,
    @CurrentAuth() auth: AuthContext | undefined,
    @Req() request: FastifyRequest,
  ): Promise<SubmissionDetailResponse> {
    const principal = optionalPrincipal(auth);
    if (!principal)
      await this.rateLimit.reserve(
        [visitorDetailKey(request.ip)],
        VISITOR_DETAIL_LIMIT,
        VISITOR_DETAIL_WINDOW_SECONDS,
      );
    return this.submissions.detail(principal, id);
  }

  /**
   * Get the source code of a submission
   *
   * @remarks
   * Needs a signed-in user with source access (the detail's `sourceAccess`
   * is `granted`). Errors: 404 `not_found`, 403 `hidden`, 403 `solve_first`
   * (solve the problem to see it) and 403 `contest_running`. Returns the submitted source text; for a file-only
   * language it is the URL of the uploaded file.
   */
  @Get(':id/source')
  source(
    @Param() { id }: SubmissionIdParamDto,
    @CurrentAuth() auth: AuthContext,
  ): Promise<SubmissionSourceResponse> {
    return this.submissions.source(auth.principal, id);
  }
}
