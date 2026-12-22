import { getQueueToken } from '@nestjs/bullmq';
import { JobProducer } from '@libs/common';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { TEST_REDIS_URL, waitUntil } from '@libs/common/testing';
import {
  contestJobs,
  finalJudgeJobId,
  rescheduleFinalJudge,
} from '@libs/contests';
import type { ContestFinalJudgeJob, FinalJudgeTarget } from '@libs/contests';
import { uuidStr } from '@libs/database';
import {
  BRIDGE_COMMANDS_STREAM,
  parseBridgeCommand,
  parseSubmissionEvent,
  SUBMISSION_EVENTS_CHANNEL,
} from '@libs/judging';
import { ContestFinalJudgeRepository } from '../src/jobs/contest-final-judge/contest-final-judge.repository';
import { ContestFinalJudgeService } from '../src/jobs/contest-final-judge/contest-final-judge.service';
import { SubmissionEffectsService } from '../src/jobs/submission-effects/submission-effects.service';
import {
  seedContest,
  seedContestSubmission,
  seedParticipation,
  seedProblem,
  seedUser,
} from './effects-fixtures';
import { setupWorkerTest } from './setup';
import type { WorkerTest } from './setup';

const hours = (count: number) => new Date(Date.now() + count * 3_600_000);

describe('FSO final judging', () => {
  let worker: WorkerTest;
  let service: ContestFinalJudgeService;
  let redis: Redis;
  const commandedIds = async () =>
    (await redis.xrange(BRIDGE_COMMANDS_STREAM, '-', '+')).flatMap(
      ([, fields]) => {
        const command = parseBridgeCommand(
          fields[fields.indexOf('command') + 1],
        );
        return command?.type === 'judge' ? command.submissionIds : [];
      },
    );
  const statusesOf = async (ids: string[]) =>
    (await worker.submissions.find({ _id: { $in: ids } }).lean()).map(
      (row) => row.status,
    );
  const fsoContest = (extra: object = {}) =>
    seedContest(worker, {
      formatName: 'final_submission',
      formatConfig: { autoJudge: true },
      startTime: hours(-3),
      endTime: hours(-1),
      ...extra,
    });
  const PENDING = {
    status: 'PD',
    result: null,
    points: null,
    judgedDate: null,
  } as const;
  /** `count` pending rows of one contestant, each on its own problem. */
  const pending = async (contest: { _id: string }, count: number) => {
    const user = await seedUser(worker);
    const participation = await seedParticipation(
      worker,
      contest._id,
      user._id,
    );
    const ids: string[] = [];
    let problem = await seedProblem(worker);
    for (let index = 0; index < count; index += 1) {
      if (index > 0) problem = await seedProblem(worker);
      ids.push(
        (
          await seedContestSubmission(worker, participation, problem._id, {
            fields: PENDING,
          })
        )._id,
      );
    }
    return { ids, problem, participation, user };
  };

  beforeAll(async () => {
    worker = await setupWorkerTest();
    service = worker.module.get(ContestFinalJudgeService);
    redis = new Redis(TEST_REDIS_URL);
  });
  afterAll(async () => {
    await redis.quit();
    await worker.teardown();
  });
  beforeEach(() => redis.del(BRIDGE_COMMANDS_STREAM));

  it('requeues each pending submission once when the job and the sweep both fire', async () => {
    const contest = await fsoContest();
    const { ids, problem, participation } = await pending(contest, 3);
    const judged = await seedContestSubmission(
      worker,
      participation,
      problem._id,
    );
    await Promise.all([
      service.judgeFinal(contest._id, { isManual: false }),
      service.sweep(),
      service.judgeFinal(contest._id, { isManual: true }),
    ]);
    const rows = await worker.submissions.find({ _id: { $in: ids } }).lean();
    expect(rows.map((row) => [row.status, row.priority])).toEqual([
      ['QU', 3],
      ['QU', 3],
      ['QU', 3],
    ]);
    expect(rows.every((row) => row.rejudgedDate !== null)).toBe(true);
    expect((await commandedIds()).sort()).toEqual([...ids].sort());
    expect(await service.judgeFinal(contest._id, { isManual: false })).toBe(0);
    expect((await worker.submissions.findById(judged._id).lean())!.status).toBe(
      'D',
    );
  });

  it('announces each requeued submission as queued, like a rejudge', async () => {
    const contest = await fsoContest();
    const { ids, user } = await pending(contest, 2);
    const subscriber = new Redis(TEST_REDIS_URL);
    const events: Array<{ submissionId: string; userId: string }> = [];
    subscriber.on('message', (_channel, message) => {
      const event = parseSubmissionEvent(message);
      // The channel is server-wide: another jest worker's submissions publish on it too.
      if (
        event?.type === 'queued' &&
        event.status === 'QU' &&
        ids.includes(event.submissionId)
      )
        events.push(event);
    });
    await subscriber.subscribe(SUBMISSION_EVENTS_CHANNEL);
    try {
      await service.judgeFinal(contest._id, { isManual: false });
      await waitUntil(() => events.length === ids.length);
      expect(events.map((event) => event.submissionId).sort()).toEqual(
        [...ids].sort(),
      );
      expect(events.every((event) => event.userId === uuidStr(user._id))).toBe(
        true,
      );
    } finally {
      await subscriber.quit();
    }
  });

  it("waits for the end and honours autoJudge, except on an editor's request", async () => {
    const running = await fsoContest({ endTime: hours(1) });
    const live = await pending(running, 2);
    const upcoming = await fsoContest({
      startTime: hours(1),
      endTime: hours(2),
    });
    const early = await pending(upcoming, 1);
    expect(await service.judgeFinal(running._id, { isManual: false })).toBe(0);
    expect(await service.judgeFinal(upcoming._id, { isManual: true })).toBe(0);
    const manualOnly = await fsoContest({ formatConfig: { autoJudge: false } });
    const waiting = await pending(manualOnly, 2);
    await service.sweep();
    expect(
      await statusesOf([...live.ids, ...early.ids, ...waiting.ids]),
    ).toEqual(['PD', 'PD', 'PD', 'PD', 'PD']);
    expect(await service.judgeFinal(running._id, { isManual: true })).toBe(2);
    expect(await statusesOf(live.ids)).toEqual(['QU', 'QU']);
    expect(await service.judgeFinal(manualOnly._id, { isManual: true })).toBe(
      2,
    );
    expect(await statusesOf(waiting.ids)).toEqual(['QU', 'QU']);
  });

  it('sweeps on past a contest that cannot be judged, which stays due', async () => {
    const unreadable = await fsoContest();
    const first = await pending(unreadable, 1);
    const second = await pending(await fsoContest(), 1);
    const repository = worker.module.get(ContestFinalJudgeRepository);
    const findContest = repository.findContest.bind(repository);
    const failing = jest
      .spyOn(repository, 'findContest')
      .mockImplementation((id) =>
        id === unreadable._id
          ? Promise.reject(new Error('unreadable contest'))
          : findContest(id),
      );
    try {
      expect(await service.sweep()).toBe(1);
    } finally {
      failing.mockRestore();
    }
    expect(await statusesOf([...first.ids, ...second.ids])).toEqual([
      'PD',
      'QU',
    ]);
    expect(await service.sweep()).toBe(1);
  });

  it('leaves a rejected pending submission rejected', async () => {
    const contest = await fsoContest();
    const { ids, problem, participation } = await pending(contest, 2);
    const rejected = await seedContestSubmission(
      worker,
      participation,
      problem._id,
      { fields: { status: 'PD', result: 'RJ', points: 0 } },
    );
    expect(await service.sweep()).toBe(2);
    expect(await service.judgeFinal(contest._id, { isManual: true })).toBe(0);
    expect(
      await worker.submissions.findById(rejected._id).lean(),
    ).toMatchObject({ status: 'PD', result: 'RJ' });
    expect((await commandedIds()).sort()).toEqual([...ids].sort());
  });

  it('judges the newest pending row of each contestant and problem first, the older ones behind all other work, and an early AC still counts site-wide', async () => {
    const contest = await fsoContest();
    const problem = await seedProblem(worker);
    const user = await seedUser(worker);
    const participation = await seedParticipation(
      worker,
      contest._id,
      user._id,
    );
    const minutesAgo = (count: number) => new Date(Date.now() - count * 60_000);
    const seed = async (date: Date) =>
      (
        await seedContestSubmission(worker, participation, problem._id, {
          fields: { ...PENDING, date },
        })
      )._id;
    const oldest = await seed(minutesAgo(3));
    const newest = await seed(minutesAgo(1));
    const middle = await seed(minutesAgo(2));
    const other = await pending(contest, 1);
    expect(await service.judgeFinal(contest._id, { isManual: false })).toBe(4);
    const priorityOf = async (id: string) =>
      (await worker.submissions.findById(id).lean())!.priority;
    expect(
      await Promise.all([newest, other.ids[0], oldest, middle].map(priorityOf)),
    ).toEqual([3, 3, 4, 4]);
    expect(await statusesOf([oldest, middle, newest])).toEqual([
      'QU',
      'QU',
      'QU',
    ]);
    const commanded = await commandedIds();
    expect(commanded.slice(0, 2).sort()).toEqual([newest, ...other.ids].sort());
    expect(commanded.slice(2).sort()).toEqual([oldest, middle].sort());
    const grade = (id: string, fields: object) =>
      worker.submissions.updateOne(
        { _id: id },
        { status: 'D', caseTotal: 1, judgedDate: new Date(), ...fields },
      );
    await grade(oldest, { result: 'AC', points: 1000, casePoints: 1 });
    await grade(newest, { result: 'WA', points: 0, casePoints: 0 });
    const effects = worker.module.get(SubmissionEffectsService);
    for (const id of [oldest, newest])
      await effects.apply({
        submissionId: id,
        userId: uuidStr(user._id),
        problemId: uuidStr(problem._id),
      });
    expect((await worker.users.findById(user._id).lean())!.problemCount).toBe(
      1,
    );
  });

  it("runs an editor's queued request through the processor, whatever autoJudge says", async () => {
    const queue = worker.module.get<Queue<ContestFinalJudgeJob>>(
      getQueueToken(contestJobs.finalJudge.queue),
    );
    const contest = await fsoContest({ formatConfig: { autoJudge: false } });
    const { ids } = await pending(contest, 2);
    await queue.add(contestJobs.finalJudge.name, {
      contestId: contest._id,
      manual: true,
    });
    await waitUntil(
      async () => (await commandedIds()).length === ids.length,
      10_000,
    );
    expect(await statusesOf(ids)).toEqual(['QU', 'QU']);
  });

  it('follows an endTime edit and ignores the stale job', async () => {
    const queue = worker.module.get<Queue<ContestFinalJudgeJob>>(
      getQueueToken(contestJobs.finalJudge.queue),
    );
    const firstEnd = new Date(Date.now() + 1500);
    const contest = await fsoContest({
      startTime: hours(-1),
      endTime: firstEnd,
    });
    const { ids } = await pending(contest, 2);
    const target = (endTime: Date): FinalJudgeTarget => ({
      id: contest._id,
      endTime,
      formatName: 'final_submission',
      formatConfig: { autoJudge: true },
    });
    const finalJudges = new JobProducer(contestJobs.finalJudge, queue);
    await rescheduleFinalJudge(finalJudges, {
      previous: null,
      next: target(firstEnd),
    });
    const laterEnd = new Date(Date.now() + 4000);
    await worker.contests.updateOne(
      { _id: contest._id },
      { endTime: laterEnd },
    );
    await rescheduleFinalJudge(finalJudges, {
      previous: target(firstEnd),
      next: target(laterEnd),
    });
    expect(await queue.getJob(finalJudgeJobId(contest._id, firstEnd))).toBe(
      undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    // Past the first end: a stale job that still fired would find the contest running.
    expect(await service.judgeFinal(contest._id, { isManual: false })).toBe(0);
    expect(await statusesOf(ids)).toEqual(['PD', 'PD']);
    // The command follows the status flip, so wait for the command.
    await waitUntil(
      async () => (await commandedIds()).length === ids.length,
      10_000,
    );
    expect(await statusesOf(ids)).toEqual(['QU', 'QU']);
    expect((await commandedIds()).sort()).toEqual([...ids].sort());
  });
});
