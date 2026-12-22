import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { BulkRejudgeResponse } from '../../submissions/batch/dto/submission-batch.dto';
import { QueuedResponse } from '../core/dto/queued.response';
import { ContestProblemOpsService } from './contest-problem-ops.service';
import {
  StrictContestProblemParamsDto,
  ContestProblemRejudgeDto,
} from './dto/contest-problem-ops.dto';

@ApiTags('Contest editing')
@Controller('api/internal/contests/:key/problems/:code')
export class ContestProblemOpsController {
  constructor(private readonly ops: ContestProblemOpsService) {}

  /**
   * Rejudge a contest problem's submissions
   *
   * @remarks
   * Requires `judge.rejudge_submission` and edit rights on the contest (403
   * `forbidden`). Rejudges the problem's submissions in this contest only.
   * Held, pending final and rejected submissions are skipped, and locked ones
   * unless `force` is set. More than 10 matches also need
   * `judge.rejudge_submission_lot`.
   * `dryRun` only reports `count` and `allowed`. 404 `not_found` when the
   * problem is not in the contest.
   */
  @Post('rejudge')
  @HttpCode(200)
  rejudge(
    @CurrentAuth() auth: AuthContext,
    @Param() { key, code }: StrictContestProblemParamsDto,
    @Body() dto: ContestProblemRejudgeDto,
  ): Promise<BulkRejudgeResponse> {
    return this.ops.rejudge(auth.principal, key, code, dto);
  }

  /**
   * Rescore a contest problem
   *
   * @remarks
   * Contest editors only. Queues a rescore of the problem's submissions in
   * this contest and of the participations that sent one, cheaper than a full
   * contest rescore; returns 202 with `queued` true. Fails with 404
   * `not_found` when the problem is not in the contest.
   */
  @Post('rescore')
  @HttpCode(202)
  rescore(
    @CurrentAuth() auth: AuthContext,
    @Param() { key, code }: StrictContestProblemParamsDto,
  ): Promise<QueuedResponse> {
    return this.ops.rescore(auth.principal, key, code);
  }
}
