import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse, Paginated } from '@libs/common';
import { PolygonClient } from '@libs/problems';
import { ImportJobStartedResponse } from '../imports/dto/import-job-started.response';
import { ProblemImportsService } from '../imports/problem-imports.service';
import { PolygonProblemResponse } from './dto/polygon-problem.response';
import {
  PolygonLinkImportDto,
  PolygonProblemLinkDto,
} from './dto/polygon-problems.dto';
import { PolygonStatusResponse } from './dto/polygon-status.response';
import { PolygonSyncRunResponse } from './dto/polygon-sync-run.response';
import { PolygonSyncRunsQueryDto } from './dto/polygon-sync-runs.dto';
import { PolygonLinkImportService } from './polygon-link-import.service';
import { PolygonLinkResolver } from './polygon-link-resolver.service';
import { PolygonSyncHistoryService } from './polygon-sync-history.service';

/**
 * Status and resolve serve anyone who may create a problem or sync one
 * (`ProblemImportsService.assertMayUsePolygon`); an import needs the rights of
 * the change it makes, like the zip import.
 */
@ApiTags('Problem editing')
@Controller('api/internal/polygon')
export class PolygonController {
  constructor(
    private readonly polygon: PolygonClient,
    private readonly resolver: PolygonLinkResolver,
    private readonly linkImports: PolygonLinkImportService,
    private readonly history: PolygonSyncHistoryService,
    private readonly imports: ProblemImportsService,
  ) {}

  /**
   * Get whether the Polygon account is connected
   *
   * @remarks
   * Needs the right to create a problem on the site (`judge.add_problem`) or
   * for an organization (`judge.create_organization_problem` and an
   * administered organization), or `judge.sync_polygon_problem`. `connected` is
   * true when both the API key and secret are set in the admin settings;
   * `accountName` is the Polygon login setters add as a READ co-author (empty
   * when unset). No call to Polygon is made. The secret is never returned.
   */
  @Get('status')
  async status(
    @CurrentAuth() auth: AuthContext,
  ): Promise<PolygonStatusResponse> {
    await this.imports.assertMayUsePolygon(auth.principal);
    return {
      connected: this.polygon.isConnected(),
      accountName: this.polygon.accountName(),
    };
  }

  /**
   * Check a Polygon problem link and preview the problem
   *
   * @remarks
   * Requires `judge.add_problem`, organization problem creation rights, or
   * `judge.sync_polygon_problem`. The body takes the problem page URL, which
   * must have a `p…` token. Returns the problem, its statement languages and
   * newest READY package. Limited to 20 checks per 10 minutes (429
   * `rate_limited`). Errors: 400 `polygon_link_invalid`; 404
   * `polygon_link_refused`; 409 `polygon_no_package`,
   * `polygon_package_not_ready`, `polygon_link_checking`,
   * `polygon_already_linked`, `polygon_linked_deleted` or
   * `polygon_not_connected`; 502 `polygon_package_unavailable`; other 502/503
   * Polygon errors.
   */
  @Post('resolve')
  @HttpCode(200)
  async resolve(
    @CurrentAuth() auth: AuthContext,
    @Body() { link, code }: PolygonProblemLinkDto,
  ): Promise<PolygonProblemResponse> {
    await this.imports.assertMayUsePolygon(auth.principal);
    return this.resolver.preview(auth, link, code);
  }

  /**
   * List the Polygon sync history of every problem
   *
   * @remarks
   * Needs `judge.edit_own_problem` and `judge.edit_all_problem` (the runs name
   * every problem). Every finished Polygon import and sync job, newest
   * first: problem code, Polygon problem, revision, package and its build time,
   * first import or sync, manual or automatic, who started it, the result and,
   * for a failure, the step it stopped at and the error shown to the requester.
   * Paged, default 20 per page (max 100). Errors: 403 `forbidden`.
   */
  @ApiPaginatedResponse(PolygonSyncRunResponse)
  @Get('syncs')
  syncs(
    @CurrentAuth() auth: AuthContext,
    @Query() query: PolygonSyncRunsQueryDto,
  ): Promise<Paginated<PolygonSyncRunResponse>> {
    return this.history.all(auth, query);
  }

  /**
   * Import a Polygon problem and link it
   *
   * @remarks
   * Needs the rights of `POST /problems/imports`; `autoSync` or `mode` update
   * also needs `judge.sync_polygon_problem` (403 `forbidden`). The body takes
   * the problem `link`, the import options and `autoSync`. A new problem is
   * private. The server downloads the newest READY package and links the
   * problem. Answers 202 with a `jobId`. Counts to 10 imports per hour (429
   * `rate_limited`). Errors: 400 `code_taken` and the link errors of
   * `POST /polygon/resolve`.
   */
  @Post('import')
  @HttpCode(202)
  importProblem(
    @CurrentAuth() auth: AuthContext,
    @Body() body: PolygonLinkImportDto,
  ): Promise<ImportJobStartedResponse> {
    return this.linkImports.importProblem(auth, body);
  }
}
