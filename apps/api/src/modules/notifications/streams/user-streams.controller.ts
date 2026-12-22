import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { ApiEventStream } from '@libs/common';
import { ResyncFrame } from '../../events/dto/resync-frame.response';
import { NotificationFrame } from './dto/notification-frame.response';
import { UserStreamsService } from './user-streams.service';

/** Server-sent events; see `ContestStreamsController`. */
@ApiTags('Live events')
@Controller('api/internal/events/user')
export class UserStreamsController {
  constructor(private readonly streams: UserStreamsService) {}

  /**
   * Stream my notification events
   *
   * @remarks
   * Signed-in callers only. Server-sent events: `notification` (`data` is
   * `{"id": "<notification id>"}`) when an inbox row is created or merged, and
   * `resync` when you must reload. Nothing is replayed, so fetch the inbox
   * after you connect. Limits: 12 streams per user, 16 per IP and 2000 in total
   * (429 `rate_limited`). The stream ends when your session or token stops
   * being valid.
   */
  @ApiEventStream(NotificationFrame, ResyncFrame)
  @Get()
  open(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): void {
    this.streams.openUser(auth, request, reply);
  }
}
