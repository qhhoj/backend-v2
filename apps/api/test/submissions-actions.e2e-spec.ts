import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { judgingJobs } from '@libs/judging';
import type { SubmissionGradedJob } from '@libs/judging';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Revision } from '@libs/database';
import type { Submission, SubmissionCase } from '@libs/database';
import { SubmissionsRepository } from '../src/modules/submissions/core/submissions.repository';
import {
  createContest,
  hoursFromNow,
  joinParticipation,
  makeCurrent,
} from './contest-fixtures';
import {
  authed,
  createProblem,
  createUserWith,
  loginAs,
  seedCatalog,
} from './problem-fixtures';
import type { Catalog, TestSession } from './problem-fixtures';
import {
  bridgeCommands,
  clearBridgeCommands,
  dataOf,
  seedSubmission,
} from './submission-fixtures';
import { errorCode, issueCodes, setupApiTest } from './setup';
import type { ApiTest } from './setup';

const SUBMISSIONS = '/api/internal/submissions';

describe('submission actions', () => {
  let api: ApiTest;
  let catalog: Catalog;
  let graded: Queue<SubmissionGradedJob>;
  let problemId: string;
  let partialProblemId: string;
  const sessions: Record<string, TestSession> = {};
  const ids: Record<string, string> = {};
  const post = (who: string, path: string, body: object = {}) =>
    authed(api.http().post(path), sessions[who]).send(body);
  const seed = async (fields: Partial<Submission> = {}) =>
    (
      await seedSubmission(api, {
        user: ids.owner,
        problem: problemId,
        language: catalog.languages.cpp,
        ...fields,
      })
    )._id;
  const row = async (id: string) =>
    (await api.submissions.findById(id).select('+cases').lean())!;
  const gradedIds = async () =>
    (await graded.getJobs(['waiting'])).map((job) => job.data.submissionId);

  beforeAll(async () => {
    api = await setupApiTest();
    catalog = await seedCatalog(api);
    graded = api.app.get(getQueueToken(judgingJobs.graded.queue));
    const roles: Array<[string, object]> = [
      ['owner', {}],
      ['other', {}],
      ['aborter', { permissions: ['judge.abort_any_submission'] }],
      [
        'manager',
        {
          permissions: [
            'judge.edit_own_problem',
            'judge.rejudge_submission',
            'judge.reject_submission',
          ],
        },
      ],
      [
        'lot',
        {
          permissions: [
            'judge.edit_own_problem',
            'judge.rejudge_submission',
            'judge.rejudge_submission_lot',
          ],
        },
      ],
      ['editor', { permissions: ['judge.edit_own_problem'] }],
      [
        'scorer',
        {
          permissions: ['judge.edit_own_problem', 'judge.change_submission'],
        },
      ],
      [
        'outsider',
        {
          permissions: [
            'judge.edit_own_problem',
            'judge.rejudge_submission',
            'judge.reject_submission',
          ],
        },
      ],
    ];
    for (const [name, extra] of roles) {
      ids[name] = (await createUserWith(api, name, extra))._id;
      sessions[name] = await loginAs(api, ids[name]);
    }
    problemId = (
      await createProblem(api, catalog, {
        code: 'acts',
        authors: [ids.manager, ids.lot, ids.editor, ids.scorer],
      })
    )._id;
    partialProblemId = (
      await createProblem(api, catalog, {
        code: 'actspartial',
        partial: true,
        points: 1600,
        authors: [ids.scorer],
      })
    )._id;
    await createProblem(api, catalog, {
      code: 'hidden',
      isPublic: false,
      authors: [ids.manager],
    });
  });
  beforeEach(async () => {
    await api.submissions.deleteMany({});
    await clearBridgeCommands(api);
    await graded.obliterate({ force: true });
  });
  afterAll(() => api.teardown());

  describe('abort', () => {
    it('refuses other users, and the owner once an admin rejudged it', async () => {
      const id = await seed({ status: 'QU', result: null });
      await post('other', `${SUBMISSIONS}/${id}/abort`)
        .expect(403)
        .expect(errorCode('forbidden'));
      const rejudged = await seed({
        status: 'QU',
        result: null,
        rejudgedDate: new Date(),
      });
      await post('owner', `${SUBMISSIONS}/${rejudged}/abort`).expect(403);
      expect((await row(id)).status).toBe('QU');
    });
  });

  describe('rejudge and reject', () => {
    it('rejudges for editors holding judge.rejudge_submission: cleared, queued at rejudge priority, bridge told', async () => {
      const id = await seed({
        points: 100,
        casePoints: 2,
        caseTotal: 2,
        time: 0.5,
        cases: [
          {
            position: 1,
            status: 'AC',
            time: 0.5,
            memory: 1,
            points: 2,
            total: 2,
            batch: null,
            feedback: '',
            extendedFeedback: '',
            output: '',
          },
        ],
        requeueCount: 1,
        retryCount: 2,
        judgeGeneration: 3,
        error: 'OLD LOG',
        judgedOn: 'judge-9',
        judgedDate: new Date(),
        memory: 123,
        currentTestcase: 4,
        batch: true,
        isPretested: true,
        effectsDueAt: new Date(),
        pinnedJudge: 'judge-9',
      });
      await post('manager', `${SUBMISSIONS}/${id}/rejudge`).expect(204);
      const after = await row(id);
      expect(after).toMatchObject({
        status: 'QU',
        result: null,
        points: null,
        casePoints: 0,
        time: null,
        cases: [],
        priority: 2,
        requeueCount: 0,
        retryCount: 0,
        judgeGeneration: 3,
        error: null,
        judgedOn: null,
        judgedDate: null,
        memory: null,
        caseTotal: 0,
        currentTestcase: 0,
        batch: false,
        isPretested: false,
        effectsDueAt: null,
        pinnedJudge: null,
      });
      expect(after.rejudgedDate).toBeInstanceOf(Date);
      expect(await bridgeCommands(api)).toEqual([
        {
          type: 'judge',
          submissionIds: [id],
          judgeName: null,
        },
      ]);
    });

    it('refuses rejudging without the permission or edit rights, while judging, and when locked', async () => {
      const id = await seed();
      await post('owner', `${SUBMISSIONS}/${id}/rejudge`).expect(403);
      await post('outsider', `${SUBMISSIONS}/${id}/rejudge`).expect(403);
      const running = await seed({ status: 'P', result: null });
      await post('manager', `${SUBMISSIONS}/${running}/rejudge`)
        .expect(409)
        .expect(errorCode('conflict'));
      const locked = await seed({ lockedAfter: new Date(Date.now() - 1000) });
      await post('manager', `${SUBMISSIONS}/${locked}/rejudge`).expect(409);
      const lockLater = await seed({
        lockedAfter: new Date(Date.now() + 3600_000),
      });
      await post('manager', `${SUBMISSIONS}/${lockLater}/rejudge`).expect(204);
      expect((await row(id)).status).toBe('D');
    });

    it('leaves a submission no judge has finished yet in its place in the queue', async () => {
      const waiting = { status: 'QU', result: null, priority: 0 } as const;
      const id = await seed({ ...waiting, pinnedJudge: 'judge-9' });
      await post('manager', `${SUBMISSIONS}/${id}/rejudge`)
        .expect(409)
        .expect(errorCode('conflict'));
      expect(await row(id)).toMatchObject({
        ...waiting,
        rejudgedDate: null,
        pinnedJudge: 'judge-9',
      });
      expect(await bridgeCommands(api)).toEqual([]);
    });

    it.each([
      ['final_submission', 'PD'],
      ['ioi', 'QU'],
    ] as const)(
      'takes back a rejected pending submission of a %s contest as %s',
      async (formatName, status) => {
        const contest = await createContest(api, { formatName });
        const id = await seed({
          status: 'PD',
          result: null,
          contest: contest._id,
        });
        await post('manager', `${SUBMISSIONS}/${id}/reject`).expect(204);
        await post('manager', `${SUBMISSIONS}/${id}/rejudge`).expect(204);
        expect(await row(id)).toMatchObject({
          status,
          result: null,
          points: null,
        });
      },
    );

    it('rejects a finished submission: RJ, no points, cases cleared, graded, in its history', async () => {
      const id = await seed({
        points: 100,
        casePoints: 2,
        cases: [
          {
            position: 1,
            status: 'AC',
            time: 0.1,
            memory: 1,
            points: 2,
            total: 2,
            batch: null,
            feedback: '',
            extendedFeedback: '',
            output: '',
          },
        ],
      });
      await post('manager', `${SUBMISSIONS}/${id}/reject`).expect(204);
      expect(await row(id)).toMatchObject({
        status: 'D',
        result: 'RJ',
        points: 0,
        casePoints: 0,
        cases: [],
        effectsDueAt: expect.any(Date) as Date,
      });
      expect(await gradedIds()).toEqual([id]);
      const queued = await seed({ status: 'QU', result: null });
      await post('manager', `${SUBMISSIONS}/${queued}/reject`).expect(409);
      await post('owner', `${SUBMISSIONS}/${id}/reject`).expect(403);
      const history = (entityId: string) =>
        api.app
          .get<Model<Revision>>(getModelToken(Revision.name))
          .find({ entity: 'submission', entityId });
      expect(await history(id)).toMatchObject([
        {
          action: 'reject',
          userId: ids.manager,
          changes: {
            result: { before: 'AC', after: 'RJ' },
            points: { before: 100, after: 0 },
          },
        },
      ]);
      expect(await history(queued)).toEqual([]);
    });

    describe('while the moderator spectates an upcoming contest (no contest scope)', () => {
      beforeEach(async () => {
        const upcoming = await createContest(api, {
          startTime: hoursFromNow(5),
          endTime: hoursFromNow(8),
        });
        await makeCurrent(
          api,
          ids.manager,
          (await joinParticipation(api, upcoming._id, ids.manager))._id,
        );
      });
      afterEach(() => makeCurrent(api, ids.manager, null));

      it('rejudges', async () => {
        await post('manager', `${SUBMISSIONS}/${await seed()}/rejudge`).expect(
          204,
        );
      });

      it('rejects', async () => {
        await post('manager', `${SUBMISSIONS}/${await seed()}/reject`).expect(
          204,
        );
      });

      it('bulk rejudges', async () => {
        await seed();
        expect(
          dataOf(
            await post('manager', `${SUBMISSIONS}/rejudge`, {
              problem: 'acts',
            }).expect(200),
          ),
        ).toEqual({ count: 1, dryRun: false, allowed: true, sample: [] });
      });
    });
  });

  describe('score override', () => {
    const override = (who: string, id: string, body: object) =>
      authed(api.http().put(`${SUBMISSIONS}/${id}/score`), sessions[who]).send({
        comment: 'checker bug',
        ...body,
      });

    it('stores the points on the problem scale so contest and solved reads agree, makes effects due and logs it', async () => {
      const id = await seed({
        problem: partialProblemId,
        result: 'WA',
        points: 10,
        casePoints: 1,
        caseTotal: 4,
      });
      await override('scorer', id, { result: 'WA', points: 1200 }).expect(204);
      expect(await row(id)).toMatchObject({
        status: 'D',
        result: 'WA',
        points: 1200,
        casePoints: 1200,
        caseTotal: 1600,
        lockedAfter: null,
        effectsDueAt: expect.any(Date) as Date,
      });
      expect(await gradedIds()).toEqual([id]);
      const [revision] = await api.app
        .get<Model<Revision>>(getModelToken(Revision.name))
        .find({ entity: 'submission', entityId: id })
        .lean();
      expect(revision).toMatchObject({
        action: 'override_score',
        comment: 'checker bug',
        changes: {
          result: { before: 'WA', after: 'WA' },
          points: { before: 10, after: 1200 },
        },
      });
      // a compile error can be scored too: it reads as graded, and `lock` keeps a rejudge off it
      const compileError = await seed({
        problem: partialProblemId,
        status: 'CE',
        result: 'CE',
        points: 0,
      });
      await override('scorer', compileError, {
        result: 'AC',
        points: 1600,
        lock: true,
      }).expect(204);
      expect(await row(compileError)).toMatchObject({
        status: 'D',
        result: 'AC',
        casePoints: 1600,
        caseTotal: 1600,
        lockedAfter: expect.any(Date) as Date,
      });
    });

    it('clears the cases of a run that stopped partway (IE, AB), so batch scoring credits none of them; a graded run keeps its cases', async () => {
      const acCase = (position: number): SubmissionCase => ({
        position,
        status: 'AC',
        time: 0.1,
        memory: 1,
        points: 2,
        total: 2,
        batch: 1,
        feedback: '',
        extendedFeedback: '',
        output: '',
      });
      const partialRun = [acCase(1), acCase(2), acCase(3)];
      for (const status of ['IE', 'AB'] as const) {
        const stopped = await seed({
          status,
          result: status,
          points: 0,
          cases: partialRun,
        });
        await override('scorer', stopped, { result: 'WA', points: 0 }).expect(
          204,
        );
        expect(await row(stopped)).toMatchObject({
          status: 'D',
          result: 'WA',
          cases: [],
        });
      }
      const graded = await seed({ result: 'WA', points: 0, cases: partialRun });
      await override('scorer', graded, { result: 'AC', points: 1000 }).expect(
        204,
      );
      expect((await row(graded)).cases).toHaveLength(3);
    });

    it('refuses scores the problem cannot give, unfinished rows and callers without the permission or edit rights', async () => {
      const id = await seed({ result: 'WA', points: 0 });
      const refusals: Array<[object, string]> = [
        [{ result: 'WA', points: 1001 }, 'points_above_problem'],
        [{ result: 'WA', points: 500 }, 'points_not_partial'],
        [{ result: 'AC', points: 0 }, 'accepted_needs_full_points'],
      ];
      for (const [body, code] of refusals)
        await override('scorer', id, body)
          .expect(400)
          .expect(issueCodes([code]));
      for (const status of ['QU', 'G', 'PD'] as const) {
        const unfinished = await seed({ status, result: null });
        await override('scorer', unfinished, { result: 'AC', points: 1000 })
          .expect(409)
          .expect(errorCode('conflict'));
        expect((await row(unfinished)).status).toBe(status);
      }
      await override('manager', id, { result: 'AC', points: 1000 }).expect(403);
      await override('owner', id, { result: 'AC', points: 1000 }).expect(403);
      expect(await row(id)).toMatchObject({ result: 'WA', points: 0 });
      expect(await gradedIds()).toEqual([]);
    });
  });

  describe('visibility and permissions', () => {
    it('still succeeds once, without a retry hazard, when the graded job cannot be enqueued', async () => {
      const add = jest
        .spyOn(graded, 'add')
        .mockRejectedValue(new Error('redis down'));
      try {
        const queued = await seed({ status: 'QU', result: null });
        await post('owner', `${SUBMISSIONS}/${queued}/abort`).expect(204);
        expect((await row(queued)).status).toBe('AB');
        const finished = await seed();
        await post('manager', `${SUBMISSIONS}/${finished}/reject`).expect(204);
        expect((await row(finished)).result).toBe('RJ');
        expect(add).toHaveBeenCalledTimes(2);
      } finally {
        add.mockRestore();
      }
      expect(await gradedIds()).toEqual([]);
    });
  });

  describe('bulk rejudge', () => {
    const bulk = (who: string, body: object) =>
      post(who, `${SUBMISSIONS}/rejudge`, { problem: 'acts', ...body });
    const insertGraded = (length: number) => {
      const template = {
        user: ids.owner,
        problem: problemId,
        language: catalog.languages.cpp,
        status: 'D',
        result: 'AC',
      };
      return api.submissions.insertMany(Array.from({ length }, () => template));
    };

    it('needs judge.rejudge_submission_lot above 10 submissions and changes nothing without it', async () => {
      const seeded = await Promise.all(
        Array.from({ length: 11 }, () => seed()),
      );
      await bulk('manager', {}).expect(403).expect(errorCode('forbidden'));
      expect(await api.submissions.countDocuments({ status: 'QU' })).toBe(0);
      expect(dataOf(await bulk('lot', {}).expect(200))).toEqual({
        count: 11,
        dryRun: false,
        allowed: true,
        sample: [],
      });
      expect(
        await api.submissions.countDocuments({ status: 'QU', priority: 3 }),
      ).toBe(11);
      const commanded = (await bridgeCommands(api)).flatMap((command) =>
        command.type === 'judge' ? command.submissionIds : [],
      );
      expect([...commanded].sort()).toEqual([...seeded].sort());
    });

    it('answers a contest batch from a caller without rights the same for a hidden and an unknown problem', async () => {
      const contest = await createContest(api, {});
      const probe = (problem: string) =>
        post('other', `${SUBMISSIONS}/rejudge`, {
          contest: contest.key,
          problem,
          dryRun: true,
        });
      await probe('hidden').expect(403).expect(errorCode('forbidden'));
      await probe('nosuch').expect(403).expect(errorCode('forbidden'));
    });

    it('resets and commands in chunks of at most 1000 ids', async () => {
      await insertGraded(2100);
      expect(dataOf(await bulk('lot', {}).expect(200))).toEqual({
        count: 2100,
        dryRun: false,
        allowed: true,
        sample: [],
      });
      const sizes = (await bridgeCommands(api)).map((command) =>
        command.type === 'judge' ? command.submissionIds.length : 0,
      );
      expect(sizes.sort()).toEqual([100, 1000, 1000]);
      expect(
        await api.submissions.countDocuments({ status: 'QU', priority: 3 }),
      ).toBe(2100);
    });

    it('filters by id range, language and result; skips locked unless forced and never touches running ones', async () => {
      const first = await seed({ result: 'WA' });
      const python = await seed({
        result: 'WA',
        language: catalog.languages.python,
      });
      const accepted = await seed({ result: 'AC' });
      const locked = await seed({
        result: 'WA',
        lockedAfter: new Date(Date.now() - 1000),
      });
      const running = await seed({ status: 'G', result: null });
      const counted = async (body: object) =>
        dataOf<{ count: number }>(await bulk('manager', body).expect(200))
          .count;
      expect(
        await counted({ results: ['WA'], languages: [catalog.languages.cpp] }),
      ).toBe(1);
      expect((await row(first)).status).toBe('QU');
      expect((await row(locked)).status).toBe('D');
      expect(await counted({ idFrom: python, idTo: accepted })).toBe(2);
      expect(await counted({ results: ['WA'], force: true })).toBe(1);
      expect((await row(locked)).status).toBe('QU');
      expect((await row(running)).status).toBe('G');
    });

    it('shows an interrupted run among the recent batches with how many it reset', async () => {
      await insertGraded(2100);
      const repository = api.app.get(SubmissionsRepository);
      const reset = repository.resetForJudging.bind(repository);
      const interrupted = jest
        .spyOn(repository, 'resetForJudging')
        .mockImplementationOnce(reset)
        .mockRejectedValueOnce(new Error('database gone'));
      try {
        await bulk('lot', {}).expect(500);
      } finally {
        interrupted.mockRestore();
      }
      const [latest] = dataOf<unknown[]>(
        await authed(
          api.http().get(`${SUBMISSIONS}/batches/recent`),
          sessions.lot,
        ).expect(200),
      );
      expect(latest).toMatchObject({
        action: 'rejudge',
        count: 1000,
        filter: { problem: 'acts' },
        user: { username: 'lot' },
      });
    });

    it('leaves a submission made after the matches were counted', async () => {
      await seed();
      const repository = api.app.get(SubmissionsRepository);
      const count = repository.count.bind(repository);
      let late = '';
      const counting = jest
        .spyOn(repository, 'count')
        .mockImplementationOnce(async (filter) => {
          const matching = await count(filter);
          late = await seed();
          return matching;
        });
      try {
        expect(
          dataOf<{ count: number }>(await bulk('manager', {}).expect(200))
            .count,
        ).toBe(1);
      } finally {
        counting.mockRestore();
      }
      expect((await row(late)).status).toBe('D');
    });

    it('keeps a rejection, also when forced or asked for by verdict, until a single rejudge', async () => {
      const rejected = await seed({ result: 'RJ', points: 0 });
      const finished = await seed();
      const counted = async (body: object) =>
        dataOf<{ count: number }>(await bulk('manager', body).expect(200))
          .count;
      expect(await counted({ results: ['RJ'], force: true })).toBe(0);
      expect(await counted({ force: true })).toBe(1);
      expect((await row(finished)).status).toBe('QU');
      expect(await row(rejected)).toMatchObject({ status: 'D', result: 'RJ' });

      await post('manager', `${SUBMISSIONS}/${rejected}/rejudge`).expect(204);
      expect(await row(rejected)).toMatchObject({ status: 'QU', result: null });
    });

    it('keeps a rejection that arrives while the batch runs', async () => {
      const id = await seed();
      const repository = api.app.get(SubmissionsRepository);
      const reset = repository.resetForJudging.bind(repository);
      const resetting = jest
        .spyOn(repository, 'resetForJudging')
        .mockImplementationOnce(async (...args) => {
          await repository.reject(id);
          return reset(...args);
        });
      try {
        expect(
          dataOf<{ count: number }>(await bulk('manager', {}).expect(200))
            .count,
        ).toBe(0);
      } finally {
        resetting.mockRestore();
      }
      expect(await row(id)).toMatchObject({ status: 'D', result: 'RJ' });
    });

    it('leaves queued submissions in their place and does not count them', async () => {
      const waiting = { status: 'QU', result: null, priority: 0 } as const;
      const queued = await seed(waiting);
      const finished = await seed();
      expect(
        dataOf<{ count: number }>(await bulk('manager', {}).expect(200)).count,
      ).toBe(1);
      expect(await row(queued)).toMatchObject({
        ...waiting,
        rejudgedDate: null,
      });
      expect((await row(finished)).status).toBe('QU');
    });

    it('leaves pending final-submission rows to contest judging', async () => {
      const pending = await seed({ status: 'PD', result: null });
      const finished = await seed();
      expect(dataOf(await bulk('manager', {}).expect(200))).toEqual({
        count: 1,
        dryRun: false,
        allowed: true,
        sample: [],
      });
      expect((await row(pending)).status).toBe('PD');
      expect((await row(finished)).status).toBe('QU');
      expect(
        (await bridgeCommands(api)).flatMap((command) =>
          command.type === 'judge' ? command.submissionIds : [],
        ),
      ).toEqual([finished]);
    });
  });
});
