import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse } from '@libs/common';
import type { Paginated } from '@libs/common';
import { EditorialResponse } from './dto/editorial.response';
import { ProblemDetailResponse } from './dto/problem-detail.response';
import {
  ProblemCodeParamDto,
  StatementLangQueryDto,
} from './dto/problem-params.dto';
import {
  ProblemListQueryDto,
  ProblemFilterQueryDto,
} from './dto/problem-list.dto';
import {
  ProblemListItemResponse,
  RandomProblemResponse,
} from './dto/problem-list.response';
import { ProblemMetaResponse } from './dto/problem-meta.response';
import { ProblemsService } from './problems.service';

@ApiTags('Problems')
@Controller('api/internal/problems')
export class ProblemsController {
  constructor(private readonly problems: ProblemsService) {}

  /**
   * List the catalogs used to classify and filter problems
   *
   * @remarks
   * Public. Returns the problem types, groups, licenses and judge languages,
   * each sorted by name. Their ids fill the filters of `GET /problems` and the
   * problem editor.
   */
  @Public()
  @Get('meta')
  meta(): ProblemMetaResponse {
    return this.problems.meta();
  }

  /**
   * Pick a random problem code
   *
   * @remarks
   * Public. Applies the same filters and visibility rules as `GET /problems`
   * (search, groups, types, points, editorial, solved, visibility) and returns
   * the code of one matching problem. Responds 404 `no_problem` when nothing
   * matches.
   */
  @Public()
  @Get('random')
  random(
    @Query() query: ProblemFilterQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<RandomProblemResponse> {
    return this.problems.randomCode(optionalPrincipal(auth), query);
  }

  /**
   * List problems visible to the viewer
   *
   * @remarks
   * Public. Returns the problems that you may see, with your solved or
   * attempted mark. `visibility` is public (default), private or all, and
   * `editable=true` keeps those you may edit. `search` needs every word in the
   * code or a title, without case or accents. `sort` takes `date`, `code`,
   * `name`, `points`, `acRate` or `userCount`, `-` for descending. `pageSize`
   * is 1-100, default 50.
   */
  @Public()
  @ApiPaginatedResponse(ProblemListItemResponse)
  @Get()
  list(
    @Query() query: ProblemListQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<Paginated<ProblemListItemResponse>> {
    return this.problems.list(optionalPrincipal(auth), query);
  }

  /**
   * Get a problem statement and its metadata
   *
   * @remarks
   * Public for problems that you may see; an unknown or invisible code is 404
   * `not_found`. `lang` picks the statement language, with the base statement
   * as fallback (`translated` tells which). Editors of the problem also get the
   * `editor` block with raw markdown, translations and people. In a running
   * contest, `contest` gives the remaining attempts.
   */
  @Public()
  @Get(':code')
  detail(
    @Param() { code }: ProblemCodeParamDto,
    @Query() { lang }: StatementLangQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<ProblemDetailResponse> {
    return this.problems.detail(optionalPrincipal(auth), code, lang);
  }

  /**
   * Get the editorial of a problem
   *
   * @remarks
   * Public once the editorial is published (`isPublic` set and `publishOn`
   * reached). Viewers with `judge.see_private_solution` and problem editors can
   * read it earlier. Responds 404 `not_found` when there is no editorial, when
   * the viewer may not read it yet, or when the viewer is taking part in a
   * contest.
   */
  @Public()
  @Get(':code/editorial')
  editorial(
    @Param() { code }: ProblemCodeParamDto,
    @Query() { lang }: StatementLangQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
  ): Promise<EditorialResponse> {
    return this.problems.editorial(optionalPrincipal(auth), code, lang);
  }
}
