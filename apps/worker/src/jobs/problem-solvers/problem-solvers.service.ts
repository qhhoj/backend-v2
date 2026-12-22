import { Injectable } from '@nestjs/common';
import { SubmissionEffectsService } from '../submission-effects/submission-effects.service';
import { ProblemSolversRepository } from './problem-solvers.repository';

/**
 * A deleted problem stops counting for points and a restored one counts again:
 * the same recompute-from-scratch that every graded submission triggers, for
 * everyone who has submitted to it.
 */
@Injectable()
export class ProblemSolversService {
  constructor(
    private readonly repository: ProblemSolversRepository,
    private readonly effects: SubmissionEffectsService,
  ) {}

  async recompute(problemId: string): Promise<number> {
    // A restore brings the problem's `userCount`/`acRate` back; they may have drifted while it was deleted.
    await this.effects.recomputeProblem(problemId);
    const users = await this.repository.userIds(problemId);
    await this.effects.recomputeUsers(users);
    return users.length;
  }
}
