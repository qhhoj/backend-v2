import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { limiterAddress } from '@libs/common';
import { ContestRankingService } from './contest-ranking.service';
import { ContestKeyParamDto } from '../core/dto/contest-params.dto';
import { RankingQueryDto } from './dto/ranking.dto';
import { RankingResponse } from './dto/ranking.response';

@ApiTags('Contests')
@Controller('api/internal/contests')
export class ContestRankingController {
  constructor(private readonly rankings: ContestRankingService) {}

  /**
   * Get the ranking of a contest
   *
   * @remarks
   * Public for visible contests. Returns rank, score and per-problem cells, and
   * ties share a rank. The scoreboard setting gives you the full board, your
   * own row, or 403 `forbidden`. Non-editors see frozen standings during a
   * freeze. A ranking access code sent as `code` shows the full board; wrong
   * codes are 403 and rate limited per IP. Before the start, only editors and
   * testers see problems.
   */
  @Public()
  @Get(':key/ranking')
  ranking(
    @Param() { key }: ContestKeyParamDto,
    @Query() { virtual, code }: RankingQueryDto,
    @CurrentAuth() auth: AuthContext | undefined,
    @Req() request: FastifyRequest,
  ): Promise<RankingResponse> {
    return this.rankings.ranking(optionalPrincipal(auth), key, {
      withVirtual: virtual,
      rankingAccess:
        code === undefined
          ? undefined
          : { accessCode: code, ip: limiterAddress(request.ip) },
    });
  }
}
