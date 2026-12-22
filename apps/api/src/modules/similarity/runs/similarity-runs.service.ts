import { Injectable } from '@nestjs/common';
import type { Principal } from '@libs/auth';
import { uuidStr } from '@libs/database';
import type { SimilarityRun } from '@libs/database';
import type { ScopeQueryDto } from '../core/dto/scope-query.dto';
import { SimilarityRunResponse } from '../core/dto/similarity-run.response';
import { RECENT_RUNS_LIMIT } from '../core/rate-limits';
import { SimilarityAccessService } from '../core/similarity-access.service';
import { SimilarityRunsRepository } from '../core/similarity-runs.repository';

/**
 * Reads runs of scopes the caller edits. A run whose job is gone is released
 * first, or it would read as active for good.
 */
@Injectable()
export class SimilarityRunsService {
  constructor(
    private readonly access: SimilarityAccessService,
    private readonly runs: SimilarityRunsRepository,
  ) {}

  async list(
    principal: Principal,
    query: ScopeQueryDto,
  ): Promise<SimilarityRunResponse[]> {
    const target = await this.access.targetOf(principal, query);
    await this.runs.releaseStale(target.scopeKey);
    const runs = await this.runs.recentRuns(target.scopeKey, RECENT_RUNS_LIMIT);
    return this.responsesOf(runs);
  }

  async detail(
    principal: Principal,
    runId: string,
  ): Promise<SimilarityRunResponse> {
    let run = await this.access.viewableRun(principal, runId);
    if (run.active) {
      await this.runs.releaseStale(run.scopeKey);
      run = await this.access.viewableRun(principal, runId);
    }
    const [response] = await this.responsesOf([run]);
    return response;
  }

  private async responsesOf(
    runs: SimilarityRun[],
  ): Promise<SimilarityRunResponse[]> {
    const groupProblemIds = runs.flatMap((run) =>
      run.groups.map((group) => uuidStr(group.problem)),
    );
    const problemCodes = await this.runs.problemCodes([
      ...new Set(groupProblemIds),
    ]);
    return runs.map((run) => SimilarityRunResponse.from(run, problemCodes));
  }
}
