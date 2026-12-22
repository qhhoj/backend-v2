import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentAuth, Public } from '@libs/auth';
import { ApiEventStream } from '@libs/common';
import type { AuthContext } from '@libs/auth';
import { ResyncFrame } from '../../events/dto/resync-frame.response';
import { ContestKeyParamDto } from '../core/dto/contest-params.dto';
import { ContestAnnouncementFrame } from './dto/contest-stream-frames.response';
import { ContestStreamsService } from './contest-streams.service';

/** Server-sent events; see `SubmissionStreamsController`. */
@ApiTags('Live events')
@Controller('api/internal/events/contests')
export class ContestStreamsController {
  constructor(private readonly streams: ContestStreamsService) {}

  /**
   * Stream live events of a contest
   *
   * @remarks
   * Public for visible contests. Server-sent events: `announcement` carries the
   * id of a new or resent announcement, and `resync` says to reload the list. A
   * heartbeat comment comes every 15 seconds, and clients reconnect after 3
   * seconds. Open streams are capped per user, per IP and in total (429
   * `rate_limited`).
   */
  @ApiEventStream(ContestAnnouncementFrame, ResyncFrame)
  @Public()
  @Get(':key')
  async contest(
    @Param() { key }: ContestKeyParamDto,
    @CurrentAuth() auth: AuthContext | undefined,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.streams.openContest(auth, key, request, reply);
  }
}
