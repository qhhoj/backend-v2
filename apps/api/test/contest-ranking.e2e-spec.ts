import { getConnectionToken } from '@nestjs/mongoose';

import type Redis from 'ioredis';

import type { Connection } from 'mongoose';

import { sha256 } from '@libs/auth';

import { REDIS } from '@libs/common';

import { purgeRankingCache, rankingCacheKeys } from '@libs/contests';

import type { Contest, ContestParticipation, User } from '@libs/database';

import { profileQueries } from '@libs/database/testing';

import type { CurrentParticipationResponse } from '../src/modules/contests/participation/dto/participation.response';

import type { ContestDetailResponse } from '../src/modules/contests/core/dto/contest-detail.response';

import { ParticipationsRepository } from '../src/modules/contests/core/participations.repository';

import type { RankingResponse } from '../src/modules/contests/ranking/dto/ranking.response';

import type { ContestStatsResponse } from '../src/modules/contests/stats/dto/contest-stats.response';

import {
  contestProblem,
  contestUrl,
  createContest,
  hoursFromNow,
  joinParticipation,
  makeCurrent,
} from './contest-fixtures';

import { createOrganization } from './organization-fixtures';

import {
  authed,
  createProblem,
  createUserWith,
  loginAs,
  seedCatalog,
} from './problem-fixtures';

import type { TestSession } from './problem-fixtures';

import { dataOf } from './submission-fixtures';

import { setupApiTest } from './setup';

import type { ApiTest } from './setup';

const UUID_PATTERN = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g;
// Scans response text for leaked numbers; ids are dropped since their digits can match by chance.
const textWithoutIds = (value: unknown) =>
  JSON.stringify(value).replace(UUID_PATTERN, '');

describe('contest ranking', () => {
  let api: ApiTest;
  let redis: Redis;
  const sessions: Record<string, TestSession> = {};
  const users: Record<string, { _id: string }> = {};
  const problems: Array<{ _id: string }> = [];
  const results = (
    score: number,
    extra: Partial<ContestParticipation> = {},
  ): Partial<ContestParticipation> => ({
    score,
    cumtime: 0,
    tiebreaker: 0,
    frozenScore: score,
    frozenCumtime: 0,
    frozenTiebreaker: 0,
    formatData: {},
    frozenFormatData: {},
    ...extra,
  });
  const ranking = async (key: string, who?: string, query = '') => {
    const request = api.http().get(contestUrl(key, `/ranking${query}`));
    return dataOf<RankingResponse>(
      await (who ? authed(request, sessions[who]) : request).expect(200),
    );
  };
  const namesOf = (board: RankingResponse) =>
    board.rows.map((row) => row.user.username);

  beforeAll(async () => {
    api = await setupApiTest();
    redis = api.app.get<Redis>(REDIS);
    const catalog = await seedCatalog(api);
    const roles: Array<[string, Partial<User>]> = [
      ['alice', {}],
      ['bob', {}],
      ['carol', {}],
      ['dan', {}],
      ['erin', {}],
      ['author', { permissions: ['judge.edit_own_contest'] }],
    ];
    for (const [name, extra] of roles) {
      users[name] = await createUserWith(api, name, extra);
      sessions[name] = await loginAs(api, users[name]._id);
    }
    problems.push(
      await createProblem(api, catalog, { code: 'rank_a' }),
      await createProblem(api, catalog, { code: 'rank_b' }),
    );
  });
  afterAll(() => api.teardown());

  describe('own standing in /contests/current', () => {
    const current = async (who: string) =>
      dataOf<CurrentParticipationResponse | null>(
        await authed(
          api.http().get('/api/internal/contests/current'),
          sessions[who],
        ).expect(200),
      );
    // alice 4242 live (frozen 10), bob 50 live (frozen 60): the live order is alice, bob; the frozen one is bob, alice.
    const seed = async (extra: Partial<Contest>) => {
      const contest = await createContest(api, extra);
      const [alice, bob] = await Promise.all([
        joinParticipation(
          api,
          contest._id,
          users.alice._id,
          results(4242, { frozenScore: 10 }),
        ),
        joinParticipation(
          api,
          contest._id,
          users.bob._id,
          results(50, { frozenScore: 60 }),
        ),
      ]);
      await makeCurrent(api, users.alice._id, alice._id);
      await makeCurrent(api, users.bob._id, bob._id);
      return contest;
    };
    afterEach(async () => {
      await makeCurrent(api, users.alice._id, null);
      await makeCurrent(api, users.bob._id, null);
    });

    it('gives each contestant their live rank and score without a freeze', async () => {
      await seed({});
      expect((await current('alice'))?.standing).toEqual({
        rank: 1,
        score: 4242,
        cumtime: 0,
        frozen: false,
      });
      expect((await current('bob'))?.standing).toMatchObject({
        rank: 2,
        score: 50,
      });
    });

    it('gives the frozen rank and score during a freeze, never the hidden live ones', async () => {
      await seed({ formatName: 'icpc', frozenLastMinutes: 180 });
      const alice = await current('alice');
      expect(alice?.standing).toEqual({
        rank: 2,
        score: 10,
        cumtime: 0,
        frozen: true,
      });
      expect((await current('bob'))?.standing).toMatchObject({
        rank: 1,
        score: 60,
      });
      expect(textWithoutIds(alice)).not.toContain('4242');
    });

    it('gives a user outside any contest no contest and no standing', async () => {
      expect(await current('carol')).toBeNull();
    });
  });

  it('orders by score, cumtime and tiebreaker with shared ranks, disqualified last, virtual rows on request, spectators never', async () => {
    const contest = await createContest(api, {
      labelStyle: 'alpha',
      problems: [
        contestProblem(problems[0]._id, 0),
        contestProblem(problems[1]._id, 1),
      ],
    });
    const cell = (time: number) => ({
      [problems[0]._id]: { time, points: 100 },
    });
    const alice = await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(200, { cumtime: 50, formatData: cell(50) }),
    );
    await joinParticipation(
      api,
      contest._id,
      users.bob._id,
      results(200, { cumtime: 50 }),
    );
    await joinParticipation(
      api,
      contest._id,
      users.carol._id,
      results(300, { formatData: cell(100) }),
    );
    await joinParticipation(
      api,
      contest._id,
      users.dan._id,
      results(-9999, { isDisqualified: true }),
    );
    await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(400, { virtual: 1, formatData: cell(10) }),
    );
    await joinParticipation(
      api,
      contest._id,
      users.erin._id,
      results(500, { virtual: -1 }),
    );
    const live = await ranking(contest.key);
    expect(namesOf(live)).toEqual([
      'carol',
      expect.stringMatching(/alice|bob/),
      expect.stringMatching(/alice|bob/),
      'dan',
    ]);
    expect(live.rows.map((row) => row.rank)).toEqual([1, 2, 2, 4]);
    expect(
      live.problems.map((problem) => [problem.label, problem.code]),
    ).toEqual([
      ['A', 'rank_a'],
      ['B', 'rank_b'],
    ]);
    // The virtual row solved first, but only live rows earn a first solve.
    expect(live.problems[0]).toMatchObject({
      firstSolve: alice._id,
      acceptedCount: 2,
    });
    const withVirtual = await ranking(contest.key, undefined, '?virtual=true');
    expect(namesOf(withVirtual)).toHaveLength(5);
    expect(withVirtual.rows[0]).toMatchObject({ virtual: 1, score: 400 });
    // The virtual row (time 10) is counted but never credited with the first solve.
    expect(withVirtual.problems[0]).toMatchObject({
      firstSolve: alice._id,
      acceptedCount: 3,
    });
    expect(namesOf(withVirtual)).not.toContain('erin');
  });

  it('shows non-editors only frozen values while frozen, editors the live ones, from separate cache keys', async () => {
    const contest = await createContest(api, {
      formatName: 'icpc',
      frozenLastMinutes: 180,
      scoreboardCacheTimeout: 60,
      authors: [users.author._id],
      problems: [contestProblem(problems[0]._id, 0)],
    });
    await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(300, {
        frozenScore: 100,
        cumtime: 12345.5,
        formatData: {
          [problems[0]._id]: { points: 300, time: 12345.5, tries: 1 },
        },
        frozenFormatData: {
          [problems[0]._id]: { points: 0, time: null, tries: 2, pending: true },
        },
      }),
    );
    const outsider = await ranking(contest.key);
    expect(outsider.frozen).toBe(true);
    expect(outsider.rows[0]).toMatchObject({
      score: 100,
      cumtime: 0,
      cells: {
        [problems[0]._id]: { points: 0, time: null, tries: 2, pending: true },
      },
    });
    expect(JSON.stringify(outsider)).not.toContain('12345.5');
    const editor = await ranking(contest.key, 'author');
    expect(editor).toMatchObject({
      frozen: false,
      rows: [{ score: 300, cumtime: 12345.5 }],
    });
    expect(JSON.stringify(await ranking(contest.key, 'bob'))).not.toContain(
      '12345.5',
    );
    const [liveOpen, liveFrozen] = [
      rankingCacheKeys(contest._id)[0],
      rankingCacheKeys(contest._id)[1],
    ];
    expect(await redis.exists(liveOpen)).toBe(0);
    expect(await redis.exists(liveFrozen)).toBe(1);
  });

  it('shows a contestant of a hidden board only their own row, others nothing, editors everything', async () => {
    const contest = await createContest(api, {
      scoreboardVisibility: 'H',
      authors: [users.author._id],
    });
    const own = await joinParticipation(
      api,
      contest._id,
      users.carol._id,
      results(10),
    );
    await joinParticipation(api, contest._id, users.dan._id, results(20));
    await makeCurrent(api, users.carol._id, own._id);
    const mine = await ranking(contest.key, 'carol');
    expect(mine.rows).toEqual([
      expect.objectContaining({
        rank: null,
        participationId: own._id,
        score: 10,
      }),
    ]);
    await authed(
      api.http().get(contestUrl(contest.key, '/ranking')),
      sessions.erin,
    ).expect(403);
    await api.http().get(contestUrl(contest.key, '/ranking')).expect(403);
    expect(namesOf(await ranking(contest.key, 'author'))).toEqual([
      'dan',
      'carol',
    ]);
  });

  it('carries each user rating and the short name of their first listed organization, never an unlisted one', async () => {
    const listed = await createOrganization(api, { shortName: 'SCH' });
    const second = await createOrganization(api, { shortName: 'SECOND' });
    const unlisted = await createOrganization(api, {
      shortName: 'HIDDEN',
      isUnlisted: true,
    });
    await api.users.updateOne(
      { _id: users.alice._id },
      { rating: 1650, organizations: [listed._id, second._id] },
    );
    await api.users.updateOne(
      { _id: users.bob._id },
      { rating: null, organizations: [] },
    );
    await api.users.updateOne(
      { _id: users.carol._id },
      { rating: 900, organizations: [unlisted._id, listed._id] },
    );
    const contest = await createContest(api, { scoreboardCacheTimeout: 60 });
    for (const name of ['alice', 'bob', 'carol'])
      await joinParticipation(api, contest._id, users[name]._id, results(10));
    const userOf = (board: RankingResponse, name: string) =>
      board.rows.find((row) => row.user.username === name)!.user;
    for (const board of [
      await ranking(contest.key),
      await ranking(contest.key, 'erin'),
      await ranking(contest.key),
    ]) {
      expect(userOf(board, 'alice')).toMatchObject({
        rating: 1650,
        organization: 'SCH',
      });
      expect(userOf(board, 'bob')).toMatchObject({
        rating: null,
        organization: null,
      });
      expect(userOf(board, 'carol')).toMatchObject({
        rating: 900,
        organization: null,
      });
      expect(JSON.stringify(board)).not.toContain('HIDDEN');
    }
    const frozen = await createContest(api, {
      formatName: 'icpc',
      frozenLastMinutes: 180,
    });
    await joinParticipation(
      api,
      frozen._id,
      users.alice._id,
      results(777, { frozenScore: 5 }),
    );
    const frozenBoard = await ranking(frozen.key);
    expect(frozenBoard.frozen).toBe(true);
    expect(userOf(frozenBoard, 'alice')).toMatchObject({
      rating: 1650,
      organization: 'SCH',
    });
    expect(frozenBoard.rows[0].score).toBe(5);
    expect(textWithoutIds(frozenBoard)).not.toContain('777');
    // Other tests scan whole boards for leaked numbers: leave the users as they were.
    await api.users.updateMany({}, { rating: null, organizations: [] });
  });

  it('names no problem before the start except to editors, by ranking code, as a listed scoreboard viewer or in the statistics', async () => {
    const contest = await createContest(api, {
      startTime: hoursFromNow(2),
      endTime: hoursFromNow(5),
      scoreboardVisibility: 'H',
      showSubmissionList: true,
      rankingAccessCodeHash: sha256('board-code'),
      viewContestScoreboard: [users.carol._id],
      authors: [users.author._id],
      problems: [contestProblem(problems[0]._id, 0)],
    });
    const codes = async (who?: string, query = '') =>
      (await ranking(contest.key, who, query)).problems.map(
        (problem) => problem.code,
      );
    expect(await codes(undefined, '?code=board-code')).toEqual([]);
    expect(await codes('carol')).toEqual([]);
    expect(await codes('author')).toEqual(['rank_a']);
    const statsCodes = async (who: string) =>
      dataOf<ContestStatsResponse>(
        await authed(
          api.http().get(contestUrl(contest.key, '/stats')),
          sessions[who],
        ).expect(200),
      ).problems.map((problem) => problem.code);
    expect(await statsCodes('carol')).toEqual([]);
    expect(await statsCodes('author')).toEqual(['rank_a']);
    await api.contests.updateOne(
      { _id: contest._id },
      { startTime: hoursFromNow(-1) },
    );
    expect(await codes(undefined, '?code=board-code')).toEqual(['rank_a']);
  });

  it('serves a cached board until its keys are purged', async () => {
    const db = api.app.get<Connection>(getConnectionToken()).db!;
    const cached = await createContest(api, { scoreboardCacheTimeout: 60 });
    const row = await joinParticipation(
      api,
      cached._id,
      users.alice._id,
      results(100),
    );
    expect((await ranking(cached.key)).rows[0].score).toBe(100);
    await api.participations.updateOne(
      { _id: row._id },
      { score: 500, frozenScore: 500 },
    );
    const operations = await profileQueries(db, () => ranking(cached.key));
    expect(
      operations.filter(
        ({ collection }) => collection === 'contestParticipations',
      ),
    ).toEqual([]);
    expect((await ranking(cached.key)).rows[0].score).toBe(100);
    await redis.del(...rankingCacheKeys(cached._id));
    expect((await ranking(cached.key)).rows[0].score).toBe(500);
  });

  it('leaks no live score, cumtime or cell to a non-editor during a freeze, through ?virtual or an own-row board', async () => {
    const liveCell = {
      [problems[0]._id]: { points: 100, time: 777.25, tries: 1 },
    };
    const frozenCell = {
      [problems[0]._id]: { points: 0, time: null, tries: 1, pending: true },
    };
    const frozenResults = (score: number, cumtime: number, virtual: number) =>
      results(score, {
        cumtime,
        tiebreaker: 31337,
        frozenScore: 1,
        frozenCumtime: 0,
        frozenTiebreaker: 0,
        formatData: liveCell,
        frozenFormatData: frozenCell,
        virtual,
      });
    const open = await createContest(api, {
      formatName: 'icpc',
      frozenLastMinutes: 180,
      scoreboardCacheTimeout: 60,
      problems: [contestProblem(problems[0]._id, 0)],
    });
    await joinParticipation(
      api,
      open._id,
      users.alice._id,
      frozenResults(900, 777.25, 0),
    );
    await joinParticipation(
      api,
      open._id,
      users.alice._id,
      frozenResults(901, 777.25, 1),
    );
    for (const who of [undefined, 'bob']) {
      for (const query of ['', '?virtual=true']) {
        const board = await ranking(open.key, who, query);
        expect(board.frozen).toBe(true);
        const text = textWithoutIds(board);
        for (const leak of ['777.25', '31337', '900', '901'])
          expect(text).not.toContain(leak);
      }
    }
    const hidden = await createContest(api, {
      scoreboardVisibility: 'H',
      formatName: 'icpc',
      frozenLastMinutes: 180,
      problems: [contestProblem(problems[0]._id, 0)],
    });
    const own = await joinParticipation(
      api,
      hidden._id,
      users.carol._id,
      frozenResults(900, 777.25, 0),
    );
    await makeCurrent(api, users.carol._id, own._id);
    const mine = await ranking(hidden.key, 'carol', '?virtual=true');
    expect(mine).toMatchObject({
      frozen: true,
      rows: [{ score: 1, cumtime: 0, tiebreaker: 0, cells: frozenCell }],
    });
    expect(textWithoutIds(mine)).not.toMatch(/777\.25|31337|900/);
  });

  it('keeps the freeze after the contest ended', async () => {
    const ended = await createContest(api, {
      formatName: 'icpc',
      startTime: hoursFromNow(-5),
      endTime: hoursFromNow(-1),
      frozenLastMinutes: 120,
      problems: [contestProblem(problems[0]._id, 0)],
    });
    await joinParticipation(
      api,
      ended._id,
      users.alice._id,
      results(300, { frozenScore: 100, cumtime: 4242 }),
    );
    const board = await ranking(ended.key);
    expect(board).toMatchObject({ frozen: true, rows: [{ score: 100 }] });
    expect(textWithoutIds(board)).not.toContain('4242');
    expect((await ranking(ended.key, 'author')).rows).toHaveLength(1);
  });

  it('never serves a live-only board to ?virtual=true or the reverse, whichever is cached first', async () => {
    const contest = await createContest(api, { scoreboardCacheTimeout: 60 });
    await joinParticipation(api, contest._id, users.alice._id, results(100));
    await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(200, { virtual: 1 }),
    );
    const sizes = async (queries: string[]) => {
      const lengths: number[] = [];
      for (const query of queries)
        lengths.push(
          (await ranking(contest.key, undefined, query)).rows.length,
        );
      return lengths;
    };
    expect(await sizes(['', '?virtual=true'])).toEqual([1, 2]);
    await redis.del(...rankingCacheKeys(contest._id));
    expect(await sizes(['?virtual=true', ''])).toEqual([2, 1]);
    expect(await redis.exists(...rankingCacheKeys(contest._id))).toBe(2);
  });

  it('builds a board once for concurrent requests and keeps it a few seconds, even with a zero timeout', async () => {
    const db = api.app.get<Connection>(getConnectionToken()).db!;
    const contest = await createContest(api);
    await joinParticipation(api, contest._id, users.alice._id, results(100));
    const queries = await profileQueries(db, () =>
      Promise.all(Array.from({ length: 8 }, () => ranking(contest.key))),
    );
    expect(
      queries.filter(
        ({ collection }) => collection === 'contestParticipations',
      ),
    ).toHaveLength(1);
    const ttlSeconds = await redis.ttl(rankingCacheKeys(contest._id)[0]);
    expect(ttlSeconds).toBeGreaterThan(0);
    expect(ttlSeconds).toBeLessThanOrEqual(5);
  });

  it('never keeps a board or solver count read before a purge that ran during its build', async () => {
    const contest = await createContest(api, {
      scoreboardCacheTimeout: 600,
      problems: [contestProblem(problems[0]._id, 0)],
    });
    const row = await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(0),
    );
    const participations = api.app.get(ParticipationsRepository);
    // Each read returns the rows of before the new result, which lands and purges before the build stores them.
    const pausedAfterRead = (method: 'rankingRows' | 'solverCountsOf') => {
      const read = participations[method].bind(participations) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const hasRead = new Promise<void>((resolve) => {
        jest.spyOn(participations, method).mockImplementationOnce((async (
          ...args: unknown[]
        ) => {
          const rows = await read(...args);
          resolve();
          await released;
          return rows;
        }) as never);
      });
      return { hasRead, release };
    };
    const solvers = async () =>
      dataOf<ContestDetailResponse>(
        await authed(
          api.http().get(contestUrl(contest.key)),
          sessions.alice,
        ).expect(200),
      ).problems![0].solverCount;
    await makeCurrent(api, users.alice._id, row._id);
    const board = pausedAfterRead('rankingRows');
    const counts = pausedAfterRead('solverCountsOf');
    const early = Promise.all([ranking(contest.key), solvers()]);
    await Promise.all([board.hasRead, counts.hasRead]);
    const cells = { [problems[0]._id]: { time: 60, points: 100 } };
    await api.participations.updateOne(
      { _id: row._id },
      results(100, { formatData: cells, frozenFormatData: cells }),
    );
    await purgeRankingCache(redis, contest._id);
    // A reader that arrives after the purge does not join the build that began before it.
    expect((await ranking(contest.key)).rows[0].score).toBe(100);
    expect(await solvers()).toBe(1);
    await redis.del(...rankingCacheKeys(contest._id));
    board.release();
    counts.release();
    await early;
    expect((await ranking(contest.key)).rows[0].score).toBe(100);
    expect(await solvers()).toBe(1);
    await makeCurrent(api, users.alice._id, null);
    jest.restoreAllMocks();
  });

  it('orders tied rows by participation id whatever the insertion order', async () => {
    const contest = await createContest(api);
    const ids = [
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ];
    for (const [index, id] of ids.entries())
      await joinParticipation(
        api,
        contest._id,
        users[['alice', 'bob', 'carol'][index]]._id,
        { ...results(100), _id: id },
      );
    expect(
      (await ranking(contest.key)).rows.map((row) => row.participationId),
    ).toEqual([...ids].sort());
  });

  it('drops the cached boards when an editor updates the contest', async () => {
    const contest = await createContest(api, {
      scoreboardCacheTimeout: 60,
      authors: [users.author._id],
    });
    const row = await joinParticipation(
      api,
      contest._id,
      users.alice._id,
      results(100),
    );
    expect((await ranking(contest.key)).rows[0].score).toBe(100);
    await api.participations.updateOne(
      { _id: row._id },
      { score: 500, frozenScore: 500 },
    );
    expect((await ranking(contest.key)).rows[0].score).toBe(100);
    await authed(api.http().patch(contestUrl(contest.key)), sessions.author)
      .send({ scoreboardCacheTimeout: 30 })
      .expect(200);
    expect((await ranking(contest.key)).rows[0].score).toBe(500);
  });
  describe('rating changes', () => {
    const ended = (hoursAgo: number, extra: Partial<Contest> = {}) =>
      createContest(api, {
        isRated: true,
        startTime: hoursFromNow(-hoursAgo - 2),
        endTime: hoursFromNow(-hoursAgo),
        authors: [users.author._id],
        problems: [contestProblem(problems[0]._id, 0)],
        ...extra,
      });
    /** One live row with the rating the rating job would have stored for it. */
    const rated = async (
      contest: { _id: string; endTime: Date },
      user: string,
      rating: number | null,
    ) => {
      const row = await joinParticipation(
        api,
        contest._id,
        users[user]._id,
        results(100),
      );
      if (rating !== null)
        await api.ratings.create({
          user: users[user]._id,
          contest: contest._id,
          participation: row._id,
          contestEndTime: contest.endTime,
          rank: 1,
          rating,
          mean: rating,
          performance: rating,
          lastRated: new Date(),
        });
      return row;
    };
    const changeOf = (board: RankingResponse, name: string) =>
      board.rows.find((row) => row.user.username === name)?.ratingChange;
    const detail = async (key: string, who: string) =>
      dataOf<ContestDetailResponse>(
        await authed(api.http().get(contestUrl(key)), sessions[who]).expect(
          200,
        ),
      );

    it('gives each rated row its rating and the change from the rating before this contest only', async () => {
      const earlier = await ended(72);
      const contest = await ended(24);
      const later = await ended(4);
      await rated(earlier, 'alice', 1500);
      await rated(contest, 'alice', 1542);
      await rated(contest, 'bob', 1400);
      await rated(contest, 'carol', null);
      await rated(later, 'alice', 1600);
      const board = await ranking(contest.key);
      expect(changeOf(board, 'alice')).toEqual({ rating: 1542, delta: 42 });
      // A first rating has no change, as on the profile chart.
      expect(changeOf(board, 'bob')).toEqual({ rating: 1400, delta: null });
      expect(changeOf(board, 'carol')).toBeNull();
      expect((await ranking(later.key)).rows[0].ratingChange).toEqual({
        rating: 1600,
        delta: 58,
      });
      expect((await detail(contest.key, 'alice')).viewer.ratingChange).toEqual({
        rating: 1542,
        delta: 42,
      });
      expect(
        (await detail(contest.key, 'carol')).viewer.ratingChange,
      ).toBeNull();
    });

    it('orders contests that end together by id, as the rating job does', async () => {
      const end = hoursFromNow(-30);
      const [first, second] = [
        '00000000-0000-4000-8000-0000000000a1',
        '00000000-0000-4000-8000-0000000000a2',
      ];
      const one = await ended(30, { _id: first, endTime: end });
      const two = await ended(30, { _id: second, endTime: end });
      await rated(two, 'dan', 1700);
      await rated(one, 'dan', 1650);
      expect(changeOf(await ranking(one.key), 'dan')).toEqual({
        rating: 1650,
        delta: null,
      });
      expect(changeOf(await ranking(two.key), 'dan')).toEqual({
        rating: 1700,
        delta: 50,
      });
    });

    it('hides rating changes on a frozen board and on an unrated contest, but not from editors', async () => {
      const frozen = await ended(6, {
        formatName: 'icpc',
        frozenLastMinutes: 30,
      });
      await rated(frozen, 'erin', 1300);
      expect(changeOf(await ranking(frozen.key), 'erin')).toBeNull();
      expect((await detail(frozen.key, 'erin')).viewer.ratingChange).toBeNull();
      expect(changeOf(await ranking(frozen.key, 'author'), 'erin')).toEqual({
        rating: 1300,
        delta: null,
      });
      const unrated = await ended(6, { isRated: false });
      await rated(unrated, 'erin', 1350);
      expect(changeOf(await ranking(unrated.key), 'erin')).toBeNull();
    });
  });
});
