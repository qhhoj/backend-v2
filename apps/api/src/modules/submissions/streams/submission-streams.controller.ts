import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentAuth, Public } from '@libs/auth';
import { ApiEventStream } from '@libs/common';
import type { AuthContext } from '@libs/auth';
import { ResyncFrame } from '../../events/dto/resync-frame.response';
import { SubmissionIdParamDto } from '../core/dto/submission-params.dto';
import {
  SubmissionFeedFrame,
  SubmissionProgressFrame,
  SubmissionStateFrame,
} from './dto/submission-stream-frames.response';
import { SubmissionStreamsService } from './submission-streams.service';

/**
 * Server-sent events. Plain `@Res()`: the service hijacks the reply; errors
 * thrown before that reach the exception filter as usual.
 */
@ApiTags('Live events')
@Controller('api/internal/events/submissions')
export class SubmissionStreamsController {
  constructor(private readonly streams: SubmissionStreamsService) {}

  /**
   * Stream the public submission feed
   *
   * @remarks
   * Public. Server-sent events `queued`, `processing`, `grading-begin` and
   * `done` for submissions that anonymous users can list, without per-case
   * progress. A `resync` event means to reload the list. A heartbeat comes
   * every 15 seconds, and clients reconnect after 3 seconds. Open streams are
   * capped per IP and per server (429 `rate_limited`).
   */
  @Public()
  @ApiEventStream(SubmissionFeedFrame, ResyncFrame)
  @Get()
  feed(@Req() request: FastifyRequest, @Res() reply: FastifyReply): void {
    this.streams.openFeed(request, reply);
  }

  /**
   * Stream the live judging progress of one submission
   *
   * @remarks
   * Public, with the access rules of the submission detail (404 or 403).
   * Server-sent events: first `state`, then `queued`, `processing`,
   * `grading-begin` and `done`. `test-case` events come only if you may see
   * every case. `resync` means to reload. Access is checked every minute, and
   * streams are capped per user and IP (429 `rate_limited`).
   */
  @Public()
  @ApiEventStream(SubmissionProgressFrame, SubmissionStateFrame, ResyncFrame)
  @Get(':id')
  submission(
    @Param() { id }: SubmissionIdParamDto,
    @CurrentAuth() auth: AuthContext | undefined,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.streams.openSubmission(auth, id, request, reply);
  }
}
