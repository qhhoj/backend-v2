import { ApiTags } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  CurrentAuth,
  NoImpersonation,
  RequirePermission,
  SessionOnly,
} from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import {
  ApiPaginatedResponse,
  RefuseNullFieldsPipe,
  RenderPreviewResponse,
} from '@libs/common';
import type { Paginated } from '@libs/common';
import { OrganizationSlugParamDto } from '../core/dto/organization-params.dto';
import type { OrganizationDetailResponse } from '../core/dto/organization.response';
import {
  CreateOrganizationDto,
  UpdateOrganizationDto,
} from './dto/organization-edit.dto';
import { OrganizationRevisionResponse } from './dto/organization-revision.response';
import {
  OrganizationAboutPreviewDto,
  OrganizationHistoryQueryDto,
} from './dto/organization-tools.dto';
import { OrganizationDeletionService } from './organization-deletion.service';
import { OrganizationEditingService } from './organization-editing.service';
import { OrganizationToolsService } from './organization-tools.service';

@ApiTags('Organizations')
@Controller('api/internal/organizations')
export class OrganizationEditingController {
  constructor(
    private readonly editing: OrganizationEditingService,
    private readonly tools: OrganizationToolsService,
    private readonly deletion: OrganizationDeletionService,
  ) {}

  /**
   * Create an organization
   *
   * @remarks
   * Requires `judge.add_organization`. You become an admin, and new
   * organizations start unlisted. Adding other admins needs
   * `judge.edit_all_organization` (422 `not_a_member`), as do `isUnlisted`,
   * `slots` and `shortName` (403 `forbidden`). A taken slug is 400
   * `validation_failed`. Without `judge.spam_organization`, a user administers
   * at most three (issue `admin_cap`: 403 for you, 400 for others).
   */
  @Post()
  @RequirePermission('judge.add_organization')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateOrganizationDto,
  ): Promise<OrganizationDetailResponse> {
    return this.editing.create(auth.principal, body);
  }

  /**
   * Edit an organization
   *
   * @remarks
   * For the organization's admins and `judge.edit_all_organization` holders.
   * `adminIds` replaces the whole list; a new admin must be a member (422
   * `not_a_member`) unless you hold that permission. `isUnlisted`, `slots` and
   * `shortName` need it too. A taken slug is 400 `validation_failed`, the limit
   * of three organizations is `admin_cap`, and no free slot is 409
   * `organization_full`.
   */
  @Patch(':slug')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param() { slug }: OrganizationSlugParamDto,
    @Body(new RefuseNullFieldsPipe(['slots'])) body: UpdateOrganizationDto,
  ): Promise<OrganizationDetailResponse> {
    return this.editing.update(auth.principal, slug, body);
  }

  /**
   * Delete an organization
   *
   * @remarks
   * Superusers only (403 `forbidden`), from a browser session (API tokens get
   * 403). A soft delete: the slug stays reserved. Problems and contests are
   * unlinked and keep their privacy, and posts are unlinked and hidden.
   * Memberships, join requests and the organization's tags are removed. Returns
   * 204, also for a repeated delete, and 404 `not_found` for an unknown slug.
   */
  @SessionOnly()
  @NoImpersonation()
  @Delete(':slug')
  @HttpCode(204)
  remove(
    @CurrentAuth() auth: AuthContext,
    @Param() { slug }: OrganizationSlugParamDto,
  ): Promise<void> {
    return this.deletion.delete(auth.principal, slug);
  }

  /**
   * Preview an organization's about text
   *
   * @remarks
   * Renders and sanitises the Markdown exactly as saving `about` would. For
   * holders of `judge.add_organization` or `judge.edit_all_organization` and
   * administrators of any organization (403 `forbidden` otherwise). Limited
   * to 60 previews per user per minute (429 `rate_limited`).
   */
  @Post('render-preview')
  @HttpCode(200)
  preview(
    @CurrentAuth() auth: AuthContext,
    @Body() { markdown }: OrganizationAboutPreviewDto,
  ): Promise<RenderPreviewResponse> {
    return this.tools.preview(auth.principal, markdown);
  }

  /**
   * List an organization's change history
   *
   * @remarks
   * Organization administrators only (403 `forbidden`). Returns the
   * recorded creates, edits and member removals, newest first, 20 per page,
   * each with its editor and the fields before and after.
   */
  @ApiPaginatedResponse(OrganizationRevisionResponse)
  @Get(':slug/revisions')
  history(
    @CurrentAuth() auth: AuthContext,
    @Param() { slug }: OrganizationSlugParamDto,
    @Query() { page }: OrganizationHistoryQueryDto,
  ): Promise<Paginated<OrganizationRevisionResponse>> {
    return this.tools.history(auth.principal, slug, page);
  }

  /**
   * Recalculate an organization's points and member count
   *
   * @remarks
   * Requires `judge.edit_all_organization`. Queues the worker's recompute of
   * the organization's performance points and member count (they are
   * otherwise refreshed only after membership or points changes) and returns
   * 204. 404 `not_found` for an unknown slug.
   */
  @Post(':slug/recalculate')
  @HttpCode(204)
  @RequirePermission('judge.edit_all_organization')
  recalculate(@Param() { slug }: OrganizationSlugParamDto): Promise<void> {
    return this.tools.recalculate(slug);
  }
}
