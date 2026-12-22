import type Redis from 'ioredis';
import { sha256 } from '@libs/auth';
import { REDIS } from '@libs/common';
import { uuidStr } from '@libs/database';
import { ParticipationsRepository } from '../src/modules/contests/core/participations.repository';
import type { User } from '@libs/database';
import type {
  ContestDetailResponse,
  ParticipationSummaryResponse,
} from '../src/modules/contests/core/dto/contest-detail.response';
import type { ContestListItemResponse } from '../src/modules/contests/core/dto/contest-list.response';
import type {
  CurrentParticipationResponse,
  ParticipationResponse,
} from '../src/modules/contests/participation/dto/participation.response';
import {
  clearRateLimits,
  contestUrl,
  createContest,
  hoursFromNow,
  joinParticipation,
  makeCurrent,
} from './contest-fixtures';
import { authed, createUserWith, loginAs } from './problem-fixtures';
import type { TestSession } from './problem-fixtures';
import { dataOf } from './submission-fixtures';
import { errorCode, setupApiTest } from './setup';
import type { ApiTest } from './setup';

describe('contest participation', () => {
  let api: ApiTest;
  const sessions: Record<string, TestSession> = {};
  const users: Record<string, { _id: string }> = {};
  const post = (who: string, key: string, action: string, body: object = {}) =>
    authed(api.http().post(contestUrl(key, `/${action}`)), sessions[who]).send(
      body,
    );
  const pointerOf = async (who: string) => {
    const pointer = (await api.users.findById(users[who]._id).lean())!
      .currentParticipation;
    return pointer ? uuidStr(pointer) : null;
  };
  const participationsOf = (contestId: string, who: string) =>
    api.participations
      .find({ contest: contestId, user: users[who]._id })
      .sort({ virtual: 1 })
      .lean();
  const newUser = async (name: string, extra: Partial<User> = {}) => {
    users[name] = await createUserWith(api, name, extra);
    sessions[name] = await loginAs(api, users[name]._id);
  };

  beforeAll(async () => {
    api = await setupApiTest();
    for (const name of [
      'alice',
      'bob',
      'carol',
      'dave',
      'erin',
      'frank',
      'tester',
      'plainauthor',
      'author',
    ])
      await newUser(
        name,
        name === 'author' ? { permissions: ['judge.edit_own_contest'] } : {},
      );
    await newUser('root', { isSuperuser: true });
  });
  afterAll(() => api.teardown());
  beforeEach(() => clearRateLimits(api));

  describe('join', () => {
    it('joins a running contest live, makes it current and counts the user', async () => {
      const contest = await createContest(api);
      const joined = dataOf<ParticipationSummaryResponse>(
        await post('alice', contest.key, 'join').expect(201),
      );
      expect(joined).toMatchObject({ virtual: 0, isRegistered: false });
      expect(await pointerOf('alice')).toBe(joined.id);
      expect((await api.contests.findById(contest._id).lean())!.userCount).toBe(
        1,
      );
      // Joining again re-enters the same participation.
      expect(
        dataOf<ParticipationSummaryResponse>(
          await post('alice', contest.key, 'join').expect(201),
        ).id,
      ).toBe(joined.id);
    });

    it('creates one live participation for concurrent joins', async () => {
      const running = await createContest(api);
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => post('bob', running.key, 'join')),
      );
      expect(responses.map((response) => response.status)).toEqual([
        201, 201, 201, 201, 201,
      ]);
      expect(await participationsOf(running._id, 'bob')).toHaveLength(1);
    });

    it('gives a live virtual run back instead of a new row, also for concurrent joins', async () => {
      const ended = await createContest(api, {
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      });
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => post('bob', ended.key, 'join')),
      );
      expect(responses.map((response) => response.status)).toEqual([
        201, 201, 201, 201, 201,
      ]);
      expect(await participationsOf(ended._id, 'bob')).toHaveLength(1);
      const [first] = await participationsOf(ended._id, 'bob');
      const again = dataOf<ParticipationSummaryResponse>(
        await post('bob', ended.key, 'join').expect(201),
      );
      expect(again.id).toBe(uuidStr(first._id));
      expect(await participationsOf(ended._id, 'bob')).toHaveLength(1);
      // A run whose time ran out is finished: the next join numbers a new one.
      await api.participations.updateOne(
        { _id: first._id },
        { realStart: hoursFromNow(-5) },
      );
      await post('bob', ended.key, 'join').expect(201);
      expect(
        (await participationsOf(ended._id, 'bob')).map((row) => row.virtual),
      ).toEqual([1, 2]);
    });

    it('starts a new run when the user joins again after leaving the live one', async () => {
      const ended = await createContest(api, {
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      });
      const first = dataOf<ParticipationSummaryResponse>(
        await post('carol', ended.key, 'join').expect(201),
      );
      await post('carol', ended.key, 'leave').expect(204);
      const second = dataOf<ParticipationSummaryResponse>(
        await post('carol', ended.key, 'join').expect(201),
      );
      expect(second.id).not.toBe(first.id);
      expect(second.virtual).toBe(first.virtual + 1);
    });

    it('ends the virtual run when the user switches to another contest', async () => {
      const options = {
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      };
      const first = await createContest(api, options);
      const other = await createContest(api, options);
      const run = dataOf<ParticipationSummaryResponse>(
        await post('erin', first.key, 'join').expect(201),
      );
      await post('erin', other.key, 'join').expect(201);
      const back = dataOf<ParticipationSummaryResponse>(
        await post('erin', first.key, 'join').expect(201),
      );
      expect(back.id).not.toBe(run.id);
    });

    it('caps new virtual runs per user per day', async () => {
      const ended = await createContest(api, {
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      });
      await api.app
        .get<Redis>(REDIS)
        .set(`rate:contest-virtual:user:${users.dave._id}`, 50);
      await post('dave', ended.key, 'join')
        .expect(429)
        .expect(errorCode('rate_limited'));
      expect(await participationsOf(ended._id, 'dave')).toHaveLength(0);
    });

    it('limits joins per user, every kind, and still lets a normal join through', async () => {
      const running = await createContest(api);
      for (let attempt = 0; attempt < 30; attempt += 1)
        await post('frank', running.key, 'join').expect(201);
      await post('frank', running.key, 'join')
        .expect(429)
        .expect(errorCode('rate_limited'));
      await post('alice', running.key, 'join').expect(201);
    });

    it('lets only editors and testers in before the start, as spectators', async () => {
      const upcoming = await createContest(api, {
        startTime: hoursFromNow(1),
        endTime: hoursFromNow(3),
        authors: [users.author._id],
      });
      await post('alice', upcoming.key, 'join')
        .expect(409)
        .expect(errorCode('contest_not_started'));
      expect(
        dataOf<ParticipationSummaryResponse>(
          await post('author', upcoming.key, 'join').expect(201),
        ).virtual,
      ).toBe(-1);
    });

    it('lets editors join a running contest whose registration closed, as spectators', async () => {
      const contest = await createContest(api, {
        registrationStart: hoursFromNow(-3),
        registrationEnd: hoursFromNow(-2),
        authors: [users.author._id],
        testers: [users.tester._id],
      });
      for (const who of ['author', 'tester'])
        expect(
          dataOf<ParticipationSummaryResponse>(
            await post(who, contest.key, 'join').expect(201),
          ).virtual,
        ).toBe(-1);
    });

    it('lets editors and testers join an ended contest as spectators, never as virtual contestants', async () => {
      const ended = await createContest(api, {
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
        authors: [users.author._id],
        testers: [users.tester._id],
      });
      for (const who of ['author', 'tester'])
        expect(
          dataOf<ParticipationSummaryResponse>(
            await post(who, ended.key, 'join').expect(201),
          ).virtual,
        ).toBe(-1);
      expect(await api.contests.findById(ended._id).lean()).toMatchObject({
        virtualCount: 0,
      });
    });

    it('keeps banned users out, superusers excepted', async () => {
      const contest = await createContest(api, {
        bannedUsers: [users.carol._id, users.root._id],
      });
      await post('carol', contest.key, 'join')
        .expect(403)
        .expect(errorCode('banned_from_contest'));
      await post('root', contest.key, 'join').expect(201);
    });

    it('lets into a private contest only those invited, not staff listed only to watch it', async () => {
      await newUser('watcher');
      await newUser('volunteer');
      await newUser('invited');
      const contest = await createContest(api, {
        isPrivate: true,
        privateContestants: [users.invited._id],
        viewContestScoreboard: [users.watcher._id],
        balloonStaff: [users.volunteer._id],
      });
      for (const who of ['watcher', 'volunteer'])
        await post(who, contest.key, 'join')
          .expect(403)
          .expect(errorCode('not_invited'));
      await post('invited', contest.key, 'join').expect(201);
    });

    it('moves a live participant whose time ran out to spectating', async () => {
      const contest = await createContest(api, { timeLimit: 600 });
      await joinParticipation(api, contest._id, users.dave._id, {
        realStart: hoursFromNow(-0.5),
      });
      expect(
        dataOf<ParticipationSummaryResponse>(
          await post('dave', contest.key, 'join').expect(201),
        ).virtual,
      ).toBe(-1);
    });
  });

  describe('access codes', () => {
    it('needs the right code, except for editors, and never spends budget on a missing code', async () => {
      const contest = await createContest(api, {
        accessCodeHash: sha256('opensesame'),
        authors: [users.author._id],
      });
      for (let attempt = 0; attempt < 12; attempt += 1)
        await post('alice', contest.key, 'join').expect(403);
      await post('alice', contest.key, 'join')
        .expect(403)
        .expect(errorCode('access_code_required'));
      await post('alice', contest.key, 'join', { accessCode: 'wrong' })
        .expect(403)
        .expect(errorCode('wrong_access_code'));
      await post('alice', contest.key, 'join', {
        accessCode: 'opensesame',
      }).expect(201);
      await post('author', contest.key, 'join').expect(201);
      // An existing participation re-enters without the code.
      await post('alice', contest.key, 'join').expect(201);
    });

    it('asks testers and authors without edit rights for the code', async () => {
      const contest = await createContest(api, {
        accessCodeHash: sha256('opensesame'),
        testers: [users.tester._id],
        authors: [users.plainauthor._id],
      });
      for (const who of ['tester', 'plainauthor']) {
        await post(who, contest.key, 'join').expect(403);
        await post(who, contest.key, 'join', {
          accessCode: 'opensesame',
        }).expect(201);
      }
    });

    it('limits guesses per user, even when the right code comes next', async () => {
      const contest = await createContest(api, {
        accessCodeHash: sha256('opensesame'),
      });
      for (let attempt = 0; attempt < 10; attempt += 1)
        await post('erin', contest.key, 'join', {
          accessCode: `guess${attempt}`,
        }).expect(403);
      await post('erin', contest.key, 'join', { accessCode: 'opensesame' })
        .expect(429)
        .expect(errorCode('rate_limited'));
    });

    it('never charges a right code', async () => {
      const contest = await createContest(api, {
        accessCodeHash: sha256('opensesame'),
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      });
      for (let attempt = 0; attempt < 9; attempt += 1)
        await post('frank', contest.key, 'join', { accessCode: 'nope' }).expect(
          403,
        );
      const redis = api.app.get<Redis>(REDIS);
      const ipCounter = async () =>
        redis.get((await redis.keys('rate:contest-code:ip:*'))[0]);
      expect(await ipCounter()).toBe('9');
      for (let attempt = 0; attempt < 3; attempt += 1)
        await post('frank', contest.key, 'join', {
          accessCode: 'opensesame',
        }).expect(201);
      expect(await ipCounter()).toBe('9');
      // The tenth failure is still allowed, the eleventh attempt is not.
      await post('frank', contest.key, 'join', { accessCode: 'nope' }).expect(
        403,
      );
      await post('frank', contest.key, 'join', {
        accessCode: 'opensesame',
      }).expect(429);
    });

    it('charges a user nothing while their address is blocked', async () => {
      await newUser('blocked');
      const contest = await createContest(api, {
        accessCodeHash: sha256('opensesame'),
      });
      const join = (accessCode: string) =>
        post('blocked', contest.key, 'join', { accessCode });
      await join('nope').expect(403);
      const redis = api.app.get<Redis>(REDIS);
      const [address] = await redis.keys('rate:contest-code:ip:*');
      await redis.set(address, 30, 'EX', 600);
      await join('opensesame').expect(429).expect(errorCode('rate_limited'));
      expect(
        await redis.get(`rate:contest-code:user:${users.blocked._id}`),
      ).toBe('1');
      await redis.del(address);
    });
  });

  describe('register', () => {
    it('registers inside the window, once, and joining later starts the clock', async () => {
      const contest = await createContest(api, {
        startTime: hoursFromNow(1),
        endTime: hoursFromNow(3),
        registrationStart: hoursFromNow(-1),
        registrationEnd: hoursFromNow(0.5),
      });
      const registered = dataOf<ParticipationSummaryResponse>(
        await post('alice', contest.key, 'register').expect(201),
      );
      expect(registered).toMatchObject({ virtual: 0, isRegistered: true });
      expect(new Date(registered.endTime)).toEqual(contest.endTime);
      await post('alice', contest.key, 'register')
        .expect(409)
        .expect(errorCode('already_registered'));
      expect((await api.contests.findById(contest._id).lean())!.userCount).toBe(
        1,
      );
      await api.contests.updateOne(
        { _id: contest._id },
        {
          startTime: hoursFromNow(-0.1),
          registrationStart: hoursFromNow(-2),
          registrationEnd: hoursFromNow(-1),
        },
      );
      const joined = dataOf<ParticipationSummaryResponse>(
        await post('alice', contest.key, 'join').expect(201),
      );
      expect(joined).toMatchObject({ id: registered.id, isRegistered: false });
      expect(Date.now() - new Date(joined.realStart).getTime()).toBeLessThan(
        60_000,
      );
      // Registration closed: an unregistered user cannot join.
      await post('bob', contest.key, 'join')
        .expect(409)
        .expect(errorCode('not_registered'));
    });

    it.each([
      ['not required', {}, 'alice', 'registration_not_required'],
      [
        'closed',
        {
          registrationStart: hoursFromNow(-3),
          registrationEnd: hoursFromNow(-2),
        },
        'alice',
        'registration_closed',
      ],
      [
        'an editor',
        { registrationEnd: hoursFromNow(0.5) },
        'author',
        'editor_cannot_register',
      ],
      [
        'a tester',
        { registrationEnd: hoursFromNow(0.5) },
        'tester',
        'editor_cannot_register',
      ],
      [
        'over, with an open-ended window',
        {
          startTime: hoursFromNow(-5),
          endTime: hoursFromNow(-1),
          registrationStart: hoursFromNow(-6),
        },
        'alice',
        'contest_ended',
      ],
      [
        'over, with a window that closed too',
        {
          startTime: hoursFromNow(-5),
          endTime: hoursFromNow(-1),
          registrationStart: hoursFromNow(-6),
          registrationEnd: hoursFromNow(-5.5),
        },
        'alice',
        'registration_closed',
      ],
    ])(
      'refuses a registration that is %s',
      async (_case, fields, who, code) => {
        const contest = await createContest(api, {
          startTime: hoursFromNow(1),
          endTime: hoursFromNow(3),
          authors: [users.author._id],
          testers: [users.tester._id],
          ...fields,
        });
        await post(who, contest.key, 'register')
          .expect(409)
          .expect(errorCode(code));
      },
    );
  });

  describe('leave and current', () => {
    it('never clears a pointer that moved to another participation', async () => {
      const contest = await createContest(api);
      const other = await createContest(api);
      const stale = await joinParticipation(api, other._id, users.erin._id);
      const joined = dataOf<ParticipationSummaryResponse>(
        await post('erin', contest.key, 'join').expect(201),
      );
      await api.app
        .get(ParticipationsRepository)
        .clearCurrent(users.erin._id, stale._id);
      expect(await pointerOf('erin')).toBe(joined.id);
    });

    it('stops counting a spectator pointer once the user leaves the contest staff, keeping a contestant pointer', async () => {
      const contest = await createContest(api, {
        testers: [users.tester._id, users.carol._id],
      });
      const spectating = dataOf<ParticipationSummaryResponse>(
        await post('tester', contest.key, 'join').expect(201),
      );
      expect(spectating.virtual).toBe(-1);
      const live = await joinParticipation(api, contest._id, users.carol._id);
      await makeCurrent(api, users.carol._id, live._id);
      await api.contests.updateOne({ _id: contest._id }, { testers: [] });
      const inContestOf = async (who: string) =>
        dataOf<ContestDetailResponse>(
          await authed(
            api.http().get(contestUrl(contest.key)),
            sessions[who],
          ).expect(200),
        ).viewer.inContest;
      expect(await inContestOf('tester')).toBe(false);
      expect(
        dataOf<CurrentParticipationResponse | null>(
          await authed(
            api.http().get('/api/internal/contests/current'),
            sessions.tester,
          ).expect(200),
        ),
      ).toBeNull();
      expect(await pointerOf('tester')).toBeNull();
      expect(await inContestOf('carol')).toBe(true);
      expect(await pointerOf('carol')).toBe(uuidStr(live._id));
      // A registration is a live row that has not ended: it does not keep a removed tester spectating.
      const upcoming = await createContest(api, {
        startTime: hoursFromNow(2),
        endTime: hoursFromNow(5),
        testers: [users.frank._id],
      });
      await joinParticipation(api, upcoming._id, users.frank._id, {
        isRegistered: true,
      });
      await post('frank', upcoming.key, 'join').expect(201);
      await api.contests.updateOne({ _id: upcoming._id }, { testers: [] });
      expect(
        dataOf<ContestDetailResponse>(
          await authed(
            api.http().get(contestUrl(upcoming.key)),
            sessions.frank,
          ).expect(200),
        ).problems,
      ).toBeNull();
    });

    it('shows a user banned from the contest as out of it while the pointer is still set', async () => {
      await newUser('bannedviewer');
      const contest = await createContest(api);
      const joined = dataOf<ParticipationSummaryResponse>(
        await post('bannedviewer', contest.key, 'join').expect(201),
      );
      await api.contests.updateOne(
        { _id: contest._id },
        { bannedUsers: [users.bannedviewer._id] },
      );
      const detail = dataOf<ContestDetailResponse>(
        await authed(
          api.http().get(contestUrl(contest.key)),
          sessions.bannedviewer,
        ).expect(200),
      );
      expect(detail.viewer.inContest).toBe(false);
      const listed = dataOf<ContestListItemResponse[]>(
        await authed(
          api.http().get(`/api/internal/contests?search=${contest.key}`),
          sessions.bannedviewer,
        ).expect(200),
      ).find(({ key }) => key === contest.key)!;
      expect(listed.viewer!.isCurrent).toBe(false);
      expect(await pointerOf('bannedviewer')).toBe(joined.id);
    });

    it('clears the current participation of a user banned from the contest', async () => {
      await newUser('banned');
      const contest = await createContest(api);
      await post('banned', contest.key, 'join').expect(201);
      await api.contests.updateOne(
        { _id: contest._id },
        { bannedUsers: [users.banned._id] },
      );
      expect(
        dataOf<CurrentParticipationResponse | null>(
          await authed(
            api.http().get('/api/internal/contests/current'),
            sessions.banned,
          ).expect(200),
        ),
      ).toBeNull();
      expect(await pointerOf('banned')).toBeNull();
    });

    it('reports the current participation and clears it once it ended or became invisible', async () => {
      const current = () =>
        authed(api.http().get('/api/internal/contests/current'), sessions.dave);
      const contest = await createContest(api);
      await post('dave', contest.key, 'join').expect(201);
      expect(
        dataOf<CurrentParticipationResponse>(await current().expect(200)),
      ).toMatchObject({
        contest: { key: contest.key },
        participation: { virtual: 0 },
      });
      await api.contests.updateOne({ _id: contest._id }, { isVisible: false });
      expect(
        dataOf<CurrentParticipationResponse | null>(
          await current().expect(200),
        ),
      ).toBeNull();
      expect(await pointerOf('dave')).toBeNull();
      const short = await createContest(api, { timeLimit: 60 });
      const participation = await joinParticipation(
        api,
        short._id,
        users.dave._id,
        { realStart: hoursFromNow(-1) },
      );
      await makeCurrent(api, users.dave._id, participation._id);
      // Even before a read clears the pointer, an ended participation is not "in the contest".
      expect(
        dataOf<ContestDetailResponse>(
          await authed(
            api.http().get(contestUrl(short.key)),
            sessions.dave,
          ).expect(200),
        ).viewer.inContest,
      ).toBe(false);
      expect(
        dataOf<CurrentParticipationResponse | null>(
          await current().expect(200),
        ),
      ).toBeNull();
      expect(await pointerOf('dave')).toBeNull();
    });
  });

  describe('participations', () => {
    it('lists a user their own participations and an editor everyone, frozen for non-editors during a freeze', async () => {
      const contest = await createContest(api, {
        formatName: 'icpc',
        frozenLastMinutes: 120,
        authors: [users.author._id],
      });
      const results = {
        score: 300,
        cumtime: 50,
        tiebreaker: 9,
        frozenScore: 100,
        frozenCumtime: 20,
        frozenTiebreaker: 4,
        formatData: { P: { points: 300 } },
        frozenFormatData: { P: { points: 100 } },
      };
      await joinParticipation(api, contest._id, users.alice._id, results);
      await joinParticipation(api, contest._id, users.bob._id, results);
      await api.users.updateOne({ _id: users.bob._id }, { rating: 1850 });
      const list = async (who: string, query = '') =>
        dataOf<ParticipationResponse[]>(
          await authed(
            api.http().get(contestUrl(contest.key, `/participations${query}`)),
            sessions[who],
          ).expect(200),
        );
      const own = await list('alice');
      expect(own.map((row) => row.user.username)).toEqual(['alice']);
      expect(own[0]).toMatchObject({ score: 100, cumtime: 20, tiebreaker: 4 });
      expect(own[0].cells).toEqual({ P: { points: 100 } });
      await authed(
        api.http().get(contestUrl(contest.key, '/participations?user=bob')),
        sessions.alice,
      ).expect(403);
      const all = await list('author');
      expect(all.map((row) => row.user.username).sort()).toEqual([
        'alice',
        'bob',
      ]);
      expect(all[0].score).toBe(300);
      expect(
        Object.fromEntries(
          all.map((row) => [row.user.username, row.user.rating]),
        ),
      ).toEqual({ alice: null, bob: 1850 });
      expect(
        (await list('author', '?user=bob')).map((row) => row.user.username),
      ).toEqual(['bob']);
    });
  });
});
