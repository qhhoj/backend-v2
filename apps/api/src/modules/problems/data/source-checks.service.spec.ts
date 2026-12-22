import { emptyProblemData } from '@libs/database';
import type { ProblemData, SourceCheck } from '@libs/database';
import type { JobProducer } from '@libs/common';
import type { SourceCheckJob } from '@libs/problems';
import type { ProblemsRepository } from '../core/problems.repository';
import { SourceChecksService } from './source-checks.service';

/** Records what the service stored and queued for one problem; `isQueueUp` false: Redis refuses the job. */
function serviceWithLog({ isQueueUp = true } = {}) {
  const stored: [string, SourceCheck | null][] = [];
  const queued: SourceCheckJob[] = [];
  const repository = {
    setSourceCheck: (_id: string, kind: string, check: SourceCheck | null) => {
      stored.push([kind, check]);
      return Promise.resolve();
    },
  } as unknown as ProblemsRepository;
  const checks = {
    enqueue: (job: SourceCheckJob) => {
      if (isQueueUp) queued.push(job);
      return Promise.resolve(isQueueUp);
    },
  } as unknown as JobProducer<SourceCheckJob>;
  return {
    service: new SourceChecksService(repository, checks),
    stored,
    queued,
  };
}

/** What a data write that made version 4 stored. */
const written = (overrides: Partial<ProblemData>) => ({
  data: { ...emptyProblemData(), ...overrides },
  dataVersion: 4,
});

describe('SourceChecksService.afterFileChange', () => {
  it('re-checks the uploaded checker when the header it compiles beside changes', async () => {
    const { service, stored, queued } = serviceWithLog();
    await service.afterFileChange(
      'p1',
      'customHeader',
      written({ customChecker: 'chk.cpp', customHeader: 'graph.h' }),
    );
    expect(queued).toEqual([
      {
        problemId: 'p1',
        kind: 'customChecker',
        file: 'chk.cpp',
        dataVersion: 4,
      },
    ]);
    expect(stored).toEqual([
      [
        'customChecker',
        {
          file: 'chk.cpp',
          status: 'pending',
          log: '',
          checkedAt: null,
          dataVersion: 4,
        },
      ],
    ]);
  });

  it('keeps the upload and says the check could not run when the queue is down', async () => {
    const { service, stored } = serviceWithLog({ isQueueUp: false });
    await service.afterFileChange(
      'p1',
      'customChecker',
      written({ customChecker: 'chk.cpp' }),
    );
    expect(stored.at(-1)).toEqual([
      'customChecker',
      expect.objectContaining({
        file: 'chk.cpp',
        status: 'unavailable',
        dataVersion: 4,
      }),
    ]);
  });

  it('queues nothing for a header change when there is no checker', async () => {
    const { service, queued } = serviceWithLog();
    await service.afterFileChange(
      'p1',
      'customHeader',
      written({ customHeader: 'graph.h' }),
    );
    expect(queued).toEqual([]);
  });

  it('never checks a generator or an archive', async () => {
    const { service, stored, queued } = serviceWithLog();
    const withChecker = written({ customChecker: 'chk.cpp' });
    await service.afterFileChange('p1', 'generator', withChecker);
    await service.afterFileChange('p1', 'archive', withChecker);
    expect([stored, queued]).toEqual([[], []]);
  });
});
