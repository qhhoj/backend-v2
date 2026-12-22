import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiPaginatedResponse, limiterAddress } from '@libs/common';
import type { Paginated } from '@libs/common';
import { ContestParticipationService } from './contest-participation.service';
import { ContestDisqualificationService } from './contest-disqualification.service';
import { ParticipationSummaryResponse } from '../core/dto/contest-detail.response';
import { ContestKeyParamDto } from '../core/dto/contest-params.dto';
import {
  BulkDisqualifyDto,
  JoinBodyDto,
  DisqualifyDto,
  ParticipationListQueryDto,
  ParticipationParamsDto,
} from './dto/participation.dto';
import {
  BulkDisqualifyResponse,
  CurrentParticipationResponse,
  ParticipationResponse,
} from './dto/participation.response';

@ApiTags('Contests')
@Controller('api/internal/contests')
export class ContestParticipationController {
  constructor(
    private readonly participation: ContestParticipationService,
    private readonly disqualification: ContestDisqualificationService,
  ) {}

  /**
   * Get the contest the viewer is currently in
   *
   * @remarks
   * Signed-in callers only. Returns the contest and participation that you take
   * part in now, or null. A participation whose time ran out does not count.
   */
  @ApiExtraModels(CurrentParticipationResponse)
  @ApiOkResponse({
    description: 'Null when the viewer is in no contest.',
    schema: {
      nullable: true,
      allOf: [{ $ref: getSchemaPath(CurrentParticipationResponse) }],
    },
  })
  @Get('current')
  current(
    @CurrentAuth() auth: AuthContext,
  ): Promise<CurrentParticipationResponse | null> {
    return this.participation.current(auth.principal);
  }

  /**
   * Register for a contest
   *
   * @remarks
   * Registers you before registration closes. Send `accessCode` if the contest
   * has one, and `acceptRules` with `acceptRulesRevision` if it has rules.
   * Refusals: 409 `editor_cannot_register`, `registration_not_required`,
   * `registration_closed`, `contest_ended`, `already_registered` or
   * `rules_changed`; 403 `not_invited`, `banned_from_contest`,
   * `access_code_required` or `wrong_access_code`; 400 `rules_not_accepted`.
   * Wrong codes are rate limited per user and IP.
   */
  @Post(':key/register')
  register(
    @CurrentAuth() auth: AuthContext,
    @Param() { key }: ContestKeyParamDto,
    @Body() { accessCode, acceptRules, acceptRulesRevision }: JoinBodyDto,
    @Req() request: FastifyRequest,
  ): Promise<ParticipationSummaryResponse> {
    return this.participation.register(auth.principal, key, {
      accessCode,
      acceptRules: acceptRules === true,
      acceptRulesRevision,
      ip: limiterAddress(request.ip),
    });
  }

  /**
   * Join a contest
   *
   * @remarks
   * Makes the contest your current one and returns the participation. It is
   * live before the contest ends and virtual after, unless virtual runs are not
   * allowed. An unfinished virtual run is resumed. Editors and testers join as
   * spectators. Refusals include 409 `contest_not_started`,
   * `virtual_disallowed` and `not_registered`, 403 `not_invited` and
   * `banned_from_contest`, and the access code and rules errors of registering.
   * Joins are rate limited (429 `rate_limited`).
   */
  @Post(':key/join')
  join(
    @CurrentAuth() auth: AuthContext,
    @Param() { key }: ContestKeyParamDto,
    @Body() { accessCode, acceptRules, acceptRulesRevision }: JoinBodyDto,
    @Req() request: FastifyRequest,
  ): Promise<ParticipationSummaryResponse> {
    return this.participation.join(auth.principal, key, {
      accessCode,
      acceptRules: acceptRules === true,
      acceptRulesRevision,
      ip: limiterAddress(request.ip),
    });
  }

  /**
   * Leave the current contest
   *
   * @remarks
   * Signed-in callers only. Clears your current contest when it is this one.
   * Returns 204, or 404 `not_in_contest` when you are not in this contest.
   */
  @Post(':key/leave')
  @HttpCode(204)
  leave(
    @CurrentAuth() auth: AuthContext,
    @Param() { key }: ContestKeyParamDto,
  ): Promise<void> {
    return this.participation.leave(auth.principal, key);
  }

  /**
   * Disqualify or reinstate a participant
   *
   * @remarks
   * Contest editors only. Sets the disqualified flag to the value sent. The
   * user is banned from or let back into the contest and moved out of it, and a
   * rescore is queued. When `contest.banAfterDisqualifications` is above 0,
   * that many disqualifications ban the account. 404 `not_found` for an unknown
   * participation, 403 `forbidden` for non-editors.
   */
  @Post(':key/participations/:id/disqualify')
  disqualify(
    @CurrentAuth() auth: AuthContext,
    @Param() { key, id }: ParticipationParamsDto,
    @Body() { disqualified }: DisqualifyDto,
  ): Promise<ParticipationSummaryResponse> {
    return this.disqualification.disqualify(
      auth.principal,
      key,
      id,
      disqualified,
    );
  }

  /**
   * Disqualify or reinstate many participants
   *
   * @remarks
   * Contest editors only. Applies `disqualified` to each listed participation
   * of the contest as the single route does (contest ban, current contest,
   * cheating ban), then purges the ranking cache and queues one rescore. An
   * id that is not a participation of this contest is reported as `failed`
   * (`not_found`) and does not stop the others; a row that already had the
   * value is `unchanged`. Limited to 20 runs per hour per user (429
   * `rate_limited`).
   */
  @Post(':key/participations/disqualify')
  @HttpCode(200)
  disqualifyMany(
    @CurrentAuth() auth: AuthContext,
    @Param() { key }: ContestKeyParamDto,
    @Body() body: BulkDisqualifyDto,
  ): Promise<BulkDisqualifyResponse> {
    return this.disqualification.disqualifyMany(auth.principal, key, body);
  }

  /**
   * List participations in a contest
   *
   * @remarks
   * Returns the viewer's own participations in the contest, or anyone's for
   * contest editors (filter by the exact `user`, or by `search` for usernames
   * containing the text; other users and `search` are refused with 403 for
   * non-editors). Live and virtual participations are included (not spectator
   * rows). Results are frozen for non-editors while the ranking is frozen.
   * Paged with `page` and `pageSize`.
   */
  @ApiPaginatedResponse(ParticipationResponse)
  @Get(':key/participations')
  participations(
    @CurrentAuth() auth: AuthContext,
    @Param() { key }: ContestKeyParamDto,
    @Query() query: ParticipationListQueryDto,
  ): Promise<Paginated<ParticipationResponse>> {
    return this.participation.participations(auth.principal, key, query);
  }
}
