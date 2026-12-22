import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Param, Post } from '@nestjs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { OrganizationCreationRights } from '../../organizations/creation/organization-creation-rights.service';
import { OrganizationSlugParamDto } from '../../organizations/core/dto/organization-params.dto';
import { ProblemDetailResponse } from '../core/dto/problem-detail.response';
import { CreateProblemDto } from './dto/problem-edit.dto';
import { ProblemEditingService } from './problem-editing.service';

@ApiTags('Problem editing')
@Controller('api/internal/organizations')
export class OrganizationProblemCreationController {
  constructor(
    private readonly editing: ProblemEditingService,
    private readonly rights: OrganizationCreationRights,
  ) {}

  /**
   * Create a problem for an organization
   *
   * @remarks
   * Requires `judge.create_organization_problem` and administration of the
   * organization, or `judge.edit_all_organization`. The problem is private to
   * it. The code must start with the organization prefix, else 400
   * `organization_code_prefix`. `authors` and `curators` may name its admins
   * and you; others need `judge.edit_all_problem`. The organization's quota is
   * charged. 404 for an unknown organization, 403 `forbidden` without the
   * rights.
   */
  @Post(':slug/problems')
  async create(
    @CurrentAuth() auth: AuthContext,
    @Param() { slug }: OrganizationSlugParamDto,
    @Body() body: CreateProblemDto,
  ): Promise<ProblemDetailResponse> {
    const target = await this.rights.problemTarget(auth.principal, slug);
    return this.editing.create(auth, body, 'create', target);
  }
}
