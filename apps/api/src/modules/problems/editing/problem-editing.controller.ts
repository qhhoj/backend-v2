import {
  Body,
  Controller,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, RequirePermission } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { RefuseNullFieldsPipe, RenderPreviewResponse } from '@libs/common';
import { CloneProblemDto } from './dto/clone.dto';
import { PutEditorialDto } from './dto/editorial.dto';
import { ProblemCodeParamDto } from '../core/dto/problem-params.dto';
import { RenderPreviewDto } from './dto/render-preview.dto';
import { PutTranslationDto, TranslationParamsDto } from './dto/translation.dto';
import { CreateProblemDto, UpdateProblemDto } from './dto/problem-edit.dto';
import { ProblemDetailResponse } from '../core/dto/problem-detail.response';
import { ProblemCloneService } from './problem-clone.service';
import { ProblemEditingService } from './problem-editing.service';
import { ProblemStatementEditingService } from './problem-statement-editing.service';

@ApiTags('Problem editing')
@Controller('api/internal/problems')
export class ProblemEditingController {
  constructor(
    private readonly editing: ProblemEditingService,
    private readonly statements: ProblemStatementEditingService,
    private readonly clones: ProblemCloneService,
  ) {}

  /**
   * Create a problem
   *
   * @remarks
   * Requires `judge.add_problem`, and you become a curator. `isPublic`,
   * `isManuallyManaged` and `isFullMarkup` need their own permissions, and
   * staff fields need `judge.edit_all_problem`. A time limit above 5 seconds
   * needs `judge.high_problem_timelimit` (400 `time_limit_too_high`). Errors:
   * 403 `quota_exceeded`, 400 `code_taken`, and 400 `data_directory_taken` when
   * the code already has test data.
   */
  @RequirePermission('judge.add_problem')
  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateProblemDto,
  ): Promise<ProblemDetailResponse> {
    return this.editing.create(auth, body, 'create');
  }

  /**
   * Suggest a problem for review
   *
   * @remarks
   * Needs `judge.suggest_new_problem`. Same body as creating a problem, but the
   * problem is stored private with the caller as its suggester and is announced
   * to the configured Discord webhook for review. Suggested problems stay
   * visible to their suggester and to reviewers until published.
   */
  @RequirePermission('judge.suggest_new_problem')
  @Post('suggest')
  suggest(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateProblemDto,
  ): Promise<ProblemDetailResponse> {
    return this.editing.create(auth, body, 'suggest');
  }

  /**
   * Update a problem
   *
   * @remarks
   * Needs edit rights (404 `not_found` if invisible, 403 `forbidden` if not
   * editable). Send only the changed fields. Gated fields follow the rules of
   * creation. Moving organizations without `judge.edit_all_problem` needs
   * rights in each (403 `organization_rights`, `site_problem_rights`). Making a
   * problem public by leaving an organization needs
   * `judge.change_public_visibility` (403 `site_publish_rights`). Other errors:
   * 409 `conflict`, 400 `organization_code_prefix` or `data_directory_taken`,
   * 403 `quota_exceeded`.
   */
  @Patch(':code')
  edit(
    @CurrentAuth() auth: AuthContext,
    @Param() { code }: ProblemCodeParamDto,
    @Body(new RefuseNullFieldsPipe(['licenseId', 'date']))
    body: UpdateProblemDto,
  ): Promise<ProblemDetailResponse> {
    return this.editing.edit(auth, code, body);
  }

  /**
   * Create or replace a statement translation
   *
   * @remarks
   * Needs edit rights on the problem. Stores the name and markdown description
   * for `lang` (`en` or `vi`). Changing the text of a full-markup problem needs
   * `judge.problem_full_markup`. The text renders unsanitized only when both
   * the problem is full-markup and its writer holds that permission. Returns
   * 204 and drops the cached PDFs.
   */
  @Put(':code/translations/:lang')
  @HttpCode(204)
  putTranslation(
    @CurrentAuth() auth: AuthContext,
    @Param() { code, lang }: TranslationParamsDto,
    @Body() body: PutTranslationDto,
  ): Promise<void> {
    return this.statements.putTranslation(auth, code, lang, body);
  }

  /**
   * Create or replace the editorial of a problem
   *
   * @remarks
   * Needs edit rights on the problem. Sets `isPublic`, the `publishOn` time (ISO
   * 8601 with offset), the author ids and the markdown `content`. Readers see
   * the editorial once it is public and `publishOn` has passed. The markdown is
   * always sanitized. Answers 204.
   */
  @Put(':code/editorial')
  @HttpCode(204)
  putEditorial(
    @CurrentAuth() auth: AuthContext,
    @Param() { code }: ProblemCodeParamDto,
    @Body() body: PutEditorialDto,
  ): Promise<void> {
    return this.statements.putEditorial(auth, code, body);
  }

  /**
   * Clone a problem under a new code
   *
   * @remarks
   * Requires `judge.clone_problem` and edit rights on the source. Copies the
   * statement and settings, but not test data, translations, editorial or
   * people. The clone is private and you are its only curator. A source that is
   * organization-private charges the organization (403 `quota_exceeded`).
   * Errors: 400 `code_taken` or `data_directory_taken`. Returns the new
   * problem.
   */
  @RequirePermission('judge.clone_problem')
  @Post(':code/clone')
  clone(
    @CurrentAuth() auth: AuthContext,
    @Param() { code }: ProblemCodeParamDto,
    @Body() body: CloneProblemDto,
  ): Promise<ProblemDetailResponse> {
    return this.clones.clone(auth, code, body);
  }

  /**
   * Render markdown to HTML for the editor preview
   *
   * @remarks
   * Needs `judge.edit_own_problem`. Renders `markdown` with one of the site's
   * render styles and returns the HTML; nothing is saved. The unsanitized
   * `problem-full` style also needs `judge.problem_full_markup`. Limited to 60
   * previews per minute per user (429 `rate_limited`).
   */
  @RequirePermission('judge.edit_own_problem')
  @Post('render-preview')
  @HttpCode(200)
  preview(
    @CurrentAuth() auth: AuthContext,
    @Body() body: RenderPreviewDto,
  ): Promise<RenderPreviewResponse> {
    return this.statements.preview(auth, body);
  }
}
