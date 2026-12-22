import { Injectable } from '@nestjs/common';
import { JobProcessor } from '@libs/common';
import { problemJobs } from '@libs/problems';
import type { SourceCheckJob } from '@libs/problems';
import { SourceCheckService } from './source-check.service';

@Injectable()
export class SourceCheckProcessor extends JobProcessor<SourceCheckJob, void>(
  problemJobs.sourceCheck,
) {
  constructor(private readonly checks: SourceCheckService) {
    super();
  }

  run(job: SourceCheckJob): Promise<void> {
    return this.checks.check(job);
  }

  /** Also after an attempt that is retried: the next one records its own result over this. */
  protected async onFailure(job: SourceCheckJob): Promise<void> {
    try {
      await this.checks.recordFailure(job);
    } catch (recordError) {
      this.logger.error(
        `Could not record the failed compile check of problem ${job.problemId}: ${(recordError as Error).message}`,
      );
    }
  }
}
