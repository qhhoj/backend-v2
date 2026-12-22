import Redis from 'ioredis';
import { TEST_REDIS_URL } from '@libs/common/testing';
import { problemDataLockKey } from '@libs/problems';
import type { SubmissionCase } from '@libs/database';
import { recordSubmissionEvents } from '@libs/judging/testing';
import type { AssignmentRef } from '@libs/judge-proto';
import type { RunFinalReport } from '../src/link/messages';
import {
  LOST_JUDGE_MESSAGE,
  PROGRESS_EVENT_INTERVAL_MS,
  RunsService,
} from '../src/submissions/runs.service';
import { RunWritesRepository } from '../src/submissions/run-writes.repository';
import { SubmissionsRepository } from '../src/submissions/submissions.repository';
import { seedCatalog, seedProblem, seedSubmission } from './fixtures';
import type { BridgeCatalog } from './fixtures';
import { setupBridgeTest } from './setup';
import type { BridgeTest } from './setup';

const JUDGE = 'judge-01';
const reported = (position: number): SubmissionCase => ({
  position,
  status: 'AC',
  time: 0.1,
  memory: 1000,
  points: 1,
  total: 1,
  batch: null,
  feedback: '',
  extendedFeedback: '',
  output: '',
});
const final = (fields: Partial<RunFinalReport> = {}): RunFinalReport => ({
  kind: 'graded',
  log: '',
  dataVersionUsed: 0,
  ...fields,
});

describe('RunsService (events and graded jobs of a run)', () => {
  let bridge: BridgeTest;
  let catalog: BridgeCatalog;
  let runs: RunsService;
  let repository: SubmissionsRepository;
  let recorder: Awaited<ReturnType<typeof recordSubmissionEvents>>;
  let codes = 0;
  const eventsOf = (id: string) =>
    recorder.events.filter((event) => event.submissionId === id);
  const typesAndStatuses = (id: string) =>
    eventsOf(id).map(({ type, status }) => [type, status]);
  const stored = async (id: string) =>
    (await bridge.submissions.findById(id).lean())!;
  /** Claims (or re-claims) `id` for JUDGE and marks it sent; `key(seq)` names the run. */
  const claim = async (id: string) => {
    const [queued] = await repository.loadQueued([id]);
    const claimed = (await runs.claim(queued, JUDGE))!;
    runs.sent(claimed);
    const ref: AssignmentRef = claimed.request.ref;
    return { ref, key: (seq: number) => ({ ref, judgeName: JUDGE, seq }) };
  };
  const newRun = async () => {
    const problem = await seedProblem(bridge, catalog, {
      code: `rs${(codes += 1)}`,
    });
    const submission = await seedSubmission(bridge, catalog, {
      problem: problem._id,
    });
    return { id: submission._id, problem, ...(await claim(submission._id)) };
  };

  beforeAll(async () => {
    bridge = await setupBridgeTest();
    catalog = await seedCatalog(bridge);
    runs = bridge.module.get(RunsService);
    repository = bridge.module.get(SubmissionsRepository);
  });
  beforeEach(async () => {
    await bridge.graded.obliterate({ force: true });
    recorder = await recordSubmissionEvents(TEST_REDIS_URL);
  });
  afterEach(() => recorder.stop());
  afterAll(() => bridge.teardown());

  it('publishes each status change once, throttles progress, and enqueues one graded job named by the run even when Final is resent', async () => {
    const { id, problem, key } = await newRun();
    await runs.accepted(key(1));
    await runs.started(key(2), false);
    const started = Date.now();
    for (let seq = 3; seq <= 22; seq += 1)
      await runs.cases(key(seq), [reported(seq - 2)]);
    const elapsed = Date.now() - started;
    expect(await runs.final(key(23), final())).toBe('applied');
    expect(await runs.final(key(23), final())).toBe('duplicate');
    await recorder.waitFor(() =>
      eventsOf(id).some((event) => event.type === 'done'),
    );
    const events = eventsOf(id);
    expect(events.map((event) => event.type).slice(0, 2)).toEqual([
      'processing',
      'grading-begin',
    ]);
    expect(events.filter((event) => event.type === 'done')).toEqual([
      expect.objectContaining({
        status: 'D',
        userId: catalog.user._id,
        problemId: problem._id,
      }),
    ]);
    const progress = events.filter((event) => event.type === 'test-case');
    expect(progress.length).toBeGreaterThanOrEqual(1);
    expect(progress.length).toBeLessThanOrEqual(
      Math.ceil(elapsed / PROGRESS_EVENT_INTERVAL_MS) + 1,
    );
    const jobs = await bridge.graded.getJobs(['waiting']);
    expect(jobs.map((job) => job.id)).toEqual([`${id}.1`]);
  });

  it('still tells the submitter how a run ended when the answer to the storing write was lost', async () => {
    const writes = bridge.module.get(RunWritesRepository);
    const loseAnswerOnce = (method: 'finishGraded' | 'retry') => {
      const original = writes[method].bind(writes) as (
        ...args: unknown[]
      ) => Promise<never>;
      jest.spyOn(writes, method).mockImplementationOnce(async (...args) => {
        await original(...args);
        throw new Error('connection lost');
      });
    };
    const graded = await newRun();
    await runs.accepted(graded.key(1));
    loseAnswerOnce('finishGraded');
    await expect(runs.final(graded.key(2), final())).rejects.toThrow();
    expect(await runs.final(graded.key(2), final())).toBe('duplicate');

    const retried = await newRun();
    await runs.accepted(retried.key(1));
    loseAnswerOnce('retry');
    const retry = final({ kind: 'retry', log: 'no data' });
    await expect(runs.final(retried.key(2), retry)).rejects.toThrow();
    expect(await runs.final(retried.key(2), retry)).toBe('duplicate');

    await recorder.waitFor(
      () => eventsOf(graded.id).length >= 2 && eventsOf(retried.id).length >= 2,
    );
    expect(typesAndStatuses(graded.id)).toEqual([
      ['processing', 'P'],
      ['done', 'D'],
    ]);
    expect(typesAndStatuses(retried.id)).toEqual([
      ['processing', 'P'],
      ['queued', 'QU'],
    ]);
    expect(
      (await bridge.graded.getJobs(['waiting'])).map((job) => job.id),
    ).toEqual([`${graded.id}.1`]);
  });

  it('publishes queued for a RETRY (a replay of it is a duplicate), and done IE with one graded job for the third', async () => {
    const { id, key } = await newRun();
    await bridge.submissions.updateOne({ _id: id }, { pinnedJudge: JUDGE });
    await runs.accepted(key(1));
    expect(
      await runs.final(key(2), final({ kind: 'retry', log: 'no data' })),
    ).toBe('applied');
    // the requeue cleared judgedOn: a replay of that Final is still re-acked, and changes nothing
    expect(
      await runs.final(key(2), final({ kind: 'retry', log: 'no data' })),
    ).toBe('duplicate');
    // the pinned judge cannot run it: any judge may take it now
    expect(await stored(id)).toMatchObject({
      status: 'QU',
      retryCount: 1,
      pinnedJudge: null,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const again = await claim(id);
      await runs.accepted(again.key(1));
      await runs.final(
        again.key(2),
        final({ kind: 'retry', log: 'no data\nmount gone' }),
      );
    }
    expect((await stored(id)).effectsDueAt).toBeInstanceOf(Date);
    await recorder.waitFor(() =>
      eventsOf(id).some((event) => event.type === 'done'),
    );
    expect(typesAndStatuses(id)).toEqual([
      ['processing', 'P'],
      ['queued', 'QU'],
      ['processing', 'P'],
      ['queued', 'QU'],
      ['processing', 'P'],
      ['done', 'IE'],
    ]);
    expect(
      (await bridge.graded.getJobs(['waiting'])).map((job) => job.id),
    ).toEqual([`${id}.3`]);
  });

  it('requeues a run whose judge stayed away, fails it the second time, and aborts it when the api asked', async () => {
    const lost = await newRun();
    expect(await runs.graceExpired(lost.ref, JUDGE, false)).toBe('requeued');
    const again = await claim(lost.id);
    expect(await runs.graceExpired(again.ref, JUDGE, false)).toBe('failed');
    expect(await stored(lost.id)).toMatchObject({
      status: 'IE',
      error: LOST_JUDGE_MESSAGE,
      requeueCount: 1,
    });
    expect(await runs.graceExpired(again.ref, JUDGE, false)).toBe('stale');
    const aborted = await newRun();
    expect(await runs.graceExpired(aborted.ref, JUDGE, true)).toBe('aborted');
    expect(await stored(aborted.id)).toMatchObject({
      status: 'AB',
      requeueCount: 0,
    });
    await recorder.waitFor(() => eventsOf(aborted.id).length === 2);
    expect(typesAndStatuses(lost.id)).toEqual([
      ['processing', 'P'],
      ['queued', 'QU'],
      ['processing', 'P'],
      ['done', 'IE'],
    ]);
  });

  it('publishes queued when an unaccepted run is released, and nothing for another judge', async () => {
    const { id, ref } = await newRun();
    expect(await runs.release(ref, 'judge-02')).toBe(false);
    expect(await runs.release(ref, JUDGE)).toBe(true);
    await recorder.waitFor(() => eventsOf(id).length === 2);
    expect(typesAndStatuses(id)).toEqual([
      ['processing', 'P'],
      ['queued', 'QU'],
    ]);
  });

  it('drops the pin of old queued rows whose judge is not connected, and only those', async () => {
    const problem = await seedProblem(bridge, catalog, {
      code: `rs${(codes += 1)}`,
    });
    const make = (fields: object) =>
      seedSubmission(bridge, catalog, { problem: problem._id, ...fields });
    const longAgo = new Date(Date.now() - 3_600_000);
    const absent = await make({ pinnedJudge: 'gone', date: longAgo });
    const recent = await make({ pinnedJudge: 'gone', date: new Date() });
    const present = await make({ pinnedJudge: 'here', date: longAgo });
    const unpinned = await repository.unpinAbsent(
      ['here'],
      new Date(Date.now() - 60_000),
    );
    expect(unpinned).toEqual([absent._id]);
    expect((await stored(absent._id)).pinnedJudge).toBeNull();
    expect((await stored(recent._id)).pinnedJudge).toBe('gone');
    expect((await stored(present._id)).pinnedJudge).toBe('here');
  });

  it("holds the claim of a row waiting for its problem's data while that data is being written", async () => {
    const { id, problem, key } = await newRun();
    await runs.accepted(key(1));
    await runs.deferred(key(2), 'data', 'DataUnavailable');
    const [queued] = await repository.loadQueued([id]);
    const redis = new Redis(TEST_REDIS_URL);
    try {
      await redis.set(problemDataLockKey(problem.code), 'writer');
      expect(await runs.claim(queued, JUDGE)).toBeNull();
      expect(await stored(id)).toMatchObject({ status: 'QU' });
      await redis.del(problemDataLockKey(problem.code));
      expect(await runs.claim(queued, JUDGE)).not.toBeNull();
    } finally {
      await redis.quit();
    }
  });
});
