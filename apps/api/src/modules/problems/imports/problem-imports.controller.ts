import {
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { ApiFileUpload } from '@libs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ImportJobResponse } from './dto/import-job.response';
import {
  ImportJobParamDto,
  ImportJobsQueryDto,
  PolygonImportQueryDto,
} from './dto/problem-import.dto';
import { ImportJobStartedResponse } from './dto/import-job-started.response';
import { ProblemImportsService } from './problem-imports.service';

@ApiTags('Problem editing')
@Controller('api/internal/problems/imports')
export class ProblemImportsController {
  constructor(private readonly imports: ProblemImportsService) {}

  /**
   * Import a Polygon package as a new or existing problem
   *
   * @remarks
   * Creating needs `judge.add_problem`, or the organization creation rights
   * with `organization`; updating needs write access to the test data (403
   * `forbidden`). Send a zip with `problem.xml` at its root (at most 512 MiB);
   * options go in the query. Answers 202 with a `jobId`. Limited to 10 imports
   * per hour (429 `rate_limited`). Errors: 400 `code_taken`,
   * `organization_code_prefix`, `no_problem_xml` or a zip error code, 404
   * unknown organization, 403 `quota_exceeded`, 413 `file_too_large`.
   */
  @ApiFileUpload()
  @Post()
  @HttpCode(202)
  start(
    @CurrentAuth() auth: AuthContext,
    @Query() query: PolygonImportQueryDto,
    @Req() request: FastifyRequest,
  ): Promise<ImportJobStartedResponse> {
    return this.imports.start(auth, query, request);
  }

  /**
   * List my Polygon imports and syncs
   *
   * @remarks
   * `mine=1` (required): the caller's import and sync jobs the queue still
   * keeps, running and finished in the last day, newest first, in the shape
   * of `GET /problems/imports/{jobId}`, so a setter can return to an import
   * after leaving its page.
   */
  @Get()
  mine(
    @CurrentAuth() auth: AuthContext,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- validated so the list is asked for explicitly with mine=1
    @Query() _query: ImportJobsQueryDto,
  ): Promise<ImportJobResponse[]> {
    return this.imports.mine(auth);
  }

  /**
   * Get the state of a Polygon import job
   *
   * @remarks
   * For the user who started the job, a superuser, or anyone who may write the
   * test data of an updated problem; others get 404 `not_found`. Returns the
   * state, the place in the queue, the result and any error with `errorCode`
   * and `retryable`. `result.attention` means a sync must repair a file step.
   * An outage is retried once after two minutes (`delayed`). Finished jobs stay
   * for a day.
   */
  @Get(':jobId')
  status(
    @CurrentAuth() auth: AuthContext,
    @Param() { jobId }: ImportJobParamDto,
  ): Promise<ImportJobResponse> {
    return this.imports.status(auth, jobId);
  }
}
