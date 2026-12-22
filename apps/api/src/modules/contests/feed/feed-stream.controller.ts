import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '@libs/auth';
import { ApiNdjsonStream } from '@libs/common';
import { ContestKeyParamDto } from '../core/dto/contest-params.dto';
import { FeedLineResponse } from './dto/feed-frame.response';
import { FeedStreamService } from './feed-stream.service';

/**
 * The path is under the events prefix, where nginx does not buffer and allows a
 * long read.
 */
@ApiTags('Live events')
@Controller('api/internal/events/contests')
export class FeedStreamController {
  constructor(private readonly streams: FeedStreamService) {}

  /**
   * Stream the event feed of a contest
   *
   * @remarks
   * Needs a feed key with HTTP Basic, like the snapshot. Sends
   * `application/x-ndjson`: the snapshot, then new events, one JSON line each,
   * checked every 10 seconds. A blank line comes every 30 seconds. Reconnect
   * when the stream ends. At most two streams per key (429 `rate_limited`). A
   * contest that is too large gives 409 `feed_too_large_for_stream`, so poll
   * the snapshot.
   */
  @Public()
  @ApiNdjsonStream(FeedLineResponse)
  @Get(':key/feed')
  async feed(
    @Param() { key }: ContestKeyParamDto,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.streams.open(request, reply, key);
  }
}
