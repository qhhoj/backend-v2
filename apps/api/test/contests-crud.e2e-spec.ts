import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { contestJobs } from '@libs/contests';
import type { ContestRatingJob, ContestRescoreJob } from '@libs/contests';
import { sha256 } from '@libs/auth';
import { newId } from '@libs/database';
import { profileQueries } from '@libs/database/testing';
import type { User } from '@libs/database';
import type { ContestDetailResponse } from '../src/modules/contests/core/dto/contest-detail.response';
import type { ContestListItemResponse } from '../src/modules/contests/core/dto/contest-list.response';
import {
  contestProblem,
  contestUrl,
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
import { dataOf, seedSubmission } from './submission-fixtures';
import { createOrganization } from './organization-fixtures';
import type Redis from 'ioredis';
import { REDIS } from '@libs/common';
import { ContestsRepository } from '../src/modules/contests/core/contests.repository';
import { ContestEditFieldsService } from '../src/modules/contests/editing/contest-edit-fields.service';
import { errorCode, setupApiTest } from './setup';
import type { ApiTest } from './setup';

const CONTESTS = '/api/internal/contests';

describe('contest CRUD', () => {
  let api: ApiTest;
  let catalog: Catalog;
  let rescores: Queue<ContestRescoreJob>;
  let ratingQueue: Queue<ContestRatingJob>;
  const sessions: Record<string, TestSession> = {};
  const users: Record<string, { _id: string }> = {};
  const problems: Record<string, { _id: string }> = {};
  const body = (extra: object = {}) => ({
    key: `round_${Math.random().toString(36).slice(2, 10)}`,
    name: 'Round',
    startTime: hoursFromNow(1).toISOString(),
    endTime: hoursFromNow(4).toISOString(),
    ...extra,
  });
  const create = (who: string, extra: object = {}) =>
    authed(api.http().post(CONTESTS), sessions[who]).send(body(extra));
  const patch = (who: string, key: string, changes: object) =>
    authed(api.http().patch(contestUrl(key)), sessions[who]).send(changes);
  const detail = async (key: string, who?: string) => {
    const request = api.http().get(contestUrl(key));
    return dataOf<ContestDetailResponse>(
      await (who ? authed(request, sessions[who]) : request).expect(200),
    );
  };
  const fieldsOf = ({ body: response }: { body: unknown }) =>
    Object.keys(
      (response as { error: { fields?: object } }).error.fields ?? {},
    );

  beforeAll(async () => {
    api = await setupApiTest();
    catalog = await seedCatalog(api);
    rescores = api.app.get(getQueueToken(contestJobs.rescore.queue));
    ratingQueue = api.app.get(getQueueToken(contestJobs.rating.queue));
    const roles: Array<[string, Partial<User>]> = [
      [
        'creator',
        {
          permissions: [
            'judge.add_contest',
            'judge.edit_own_contest',
            'judge.contest_access_code',
          ],
        },
      ],
      [
        'longCreator',
        { permissions: ['judge.add_contest', 'judge.long_contest_duration'] },
      ],
      [
        'privateCreator',
        {
          permissions: [
            'judge.add_contest',
            'judge.edit_own_contest',
            'judge.create_private_contest',
          ],
        },
      ],
      ['rater', { permissions: ['judge.add_contest', 'judge.contest_rating'] }],
      ['codeless', { permissions: ['judge.edit_own_contest'] }],
      ['tester', {}],
      ['author', {}],
      ['plain', {}],
      ['dave', {}],
      ['erin', {}],
      ['frank', {}],
    ];
    for (const [name, extra] of roles) {
      users[name] = await createUserWith(api, name, extra);
      sessions[name] = await loginAs(api, users[name]._id);
    }
    problems.open = await createProblem(api, catalog, { code: 'open' });
    problems.second = await createProblem(api, catalog, { code: 'second' });
    problems.secret = await createProblem(api, catalog, {
      code: 'secret',
      isPublic: false,
    });
    problems.tested = await createProblem(api, catalog, {
      code: 'tested',
      isPublic: false,
      testers: [users.creator._id],
    });
  });
  afterAll(() => api.teardown());
  beforeEach(async () => {
    await rescores.obliterate({ force: true });
    await ratingQueue.obliterate({ force: true });
  });

  describe('create', () => {
    it('needs judge.add_contest', () =>
      create('plain').expect(403).expect(errorCode('forbidden')));

    it('makes the creator an author, renders the description and hashes the access code', async () => {
      const response = await create('creator', {
        description: 'Solve **all**',
        accessCode: 'letmein',
        problems: [{ problem: problems.open._id, points: 50 }],
        labelStyle: 'alpha',
      }).expect(201);
      const created = dataOf<ContestDetailResponse>(response);
      expect(created.authors.map((author) => author.username)).toEqual([
        'creator',
      ]);
      expect(created.descriptionHtml).toContain('<strong>all</strong>');
      expect(created.requiresAccessCode).toBe(true);
      expect(JSON.stringify(response.body)).not.toContain('letmein');
      const stored = (await api.contests.findOne({ key: created.key }).lean())!;
      expect(stored.accessCodeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.formatConfig).toEqual({});
      expect(stored.problems).toMatchObject([
        { points: 50, order: 0, partial: true },
      ]);
    });

    it("fills the chosen format's defaults when a create sends no config", async () => {
      const created = dataOf<ContestDetailResponse>(
        await create('creator', { formatName: 'icpc' }).expect(201),
      );
      expect(
        (await api.contests.findOne({ key: created.key }).lean())!.formatConfig,
      ).toEqual({ penalty: 20 });
    });

    it('lists the creator once among the authors', async () => {
      const created = dataOf<ContestDetailResponse>(
        await create('creator', { authors: [users.creator._id] }).expect(201),
      );
      expect(created.authors).toHaveLength(1);
      const stored = await api.contests.findOne({ key: created.key }).lean();
      expect(stored!.authors).toHaveLength(1);
    });

    it('stores no hash for an empty access code', async () => {
      const created = dataOf<ContestDetailResponse>(
        await create('creator', { accessCode: '' }).expect(201),
      );
      expect(created.requiresAccessCode).toBe(false);
      expect(
        (await api.contests.findOne({ key: created.key }).lean())!
          .accessCodeHash,
      ).toBeNull();
    });

    it.each([
      [
        'an end before the start',
        { startTime: hoursFromNow(5).toISOString() },
        'endTime',
      ],
      [
        'a registration ending after the contest',
        { registrationEnd: hoursFromNow(9).toISOString() },
        'registrationEnd',
      ],
      [
        'a registration starting after the contest start',
        { registrationStart: hoursFromNow(2).toISOString() },
        'registrationStart',
      ],
      [
        'an invalid format config',
        { formatName: 'icpc', formatConfig: { penalty: -5 } },
        'formatConfig',
      ],
      [
        'a config key of another format',
        { formatConfig: { penalty: 5 } },
        'formatConfig',
      ],
      ['the reserved key current', { key: 'current' }, 'key'],
      [
        'an invisible problem',
        { problems: [{ problem: 'PLACEHOLDER', points: 1 }] },
        'problems',
      ],
      [
        'a private problem the creator only tests',
        { problems: [{ problem: 'TESTED', points: 1 }] },
        'problems',
      ],
      [
        'the same problem twice',
        {
          problems: [
            { problem: 'OPEN', points: 1 },
            { problem: 'OPEN', points: 2 },
          ],
        },
        'problems',
      ],
      [
        'an unknown author',
        { authors: ['0190a0a0-0000-7000-8000-000000000000'] },
        'authors',
      ],
    ])('rejects %s', async (_case, extra, field) => {
      const withIds = JSON.parse(
        JSON.stringify(extra)
          .replace('PLACEHOLDER', problems.secret._id)
          .replace('TESTED', problems.tested._id)
          .replaceAll('OPEN', problems.open._id),
      ) as object;
      expect(fieldsOf(await create('creator', withIds).expect(400))).toContain(
        field,
      );
    });

    it('limits the duration to 14 days without judge.long_contest_duration', async () => {
      const long = {
        startTime: hoursFromNow(1).toISOString(),
        endTime: hoursFromNow(1 + 15 * 24).toISOString(),
      };
      const refused = await create('creator', long).expect(400);
      expect(fieldsOf(refused)).toEqual(['endTime']);
      expect(
        (refused.body as { error: { issues: { code: string }[] } }).error
          .issues,
      ).toEqual([expect.objectContaining({ code: 'contest_too_long' })]);
      await create('longCreator', long).expect(201);
      // 14 days and 23 hours still count as 14, because only whole days count.
      await create('creator', {
        ...long,
        endTime: hoursFromNow(1 + 14 * 24 + 23).toISOString(),
      }).expect(201);
    });

    it('answers 409 for a taken key', async () => {
      await create('creator', { key: 'taken' }).expect(201);
      await create('creator', { key: 'taken' })
        .expect(409)
        .expect(errorCode('conflict'));
    });

    it.each([
      ['rating', { isRated: true }, 'creator', 'rater'],
      ['privacy', { isPrivate: true }, 'creator', 'privateCreator'],
      [
        'ranking code',
        { rankingAccessCode: 'board' },
        'privateCreator',
        'creator',
      ],
    ])(
      'gates %s fields on their permission',
      async (_case, fields, without, withPermission) => {
        await create(without, fields)
          .expect(403)
          .expect(errorCode('forbidden'));
        await create(withPermission, fields).expect(201);
      },
    );

    it('lets a private-contest creator make only a private contest visible', async () => {
      await create('privateCreator', { isVisible: true }).expect(403);
      await create('privateCreator', {
        isVisible: true,
        isPrivate: true,
      }).expect(201);
      await create('creator', { isVisible: true, isPrivate: true }).expect(403);
    });

    it.each([
      ['isPrivate', { isPrivate: true }, { isPrivate: false }],
      [
        'isOrganizationPrivate',
        { isOrganizationPrivate: true },
        { isOrganizationPrivate: false },
      ],
    ])(
      'keeps a visible contest out of public view when %s is cleared without change_contest_visibility',
      async (_case, privately, publicly) => {
        const { key } = dataOf<{ key: string }>(
          await create('privateCreator', {
            isVisible: true,
            ...privately,
          }).expect(201),
        );
        await patch('privateCreator', key, publicly)
          .expect(403)
          .expect(errorCode('forbidden'));
        await api.http().get(contestUrl(key)).expect(404);
        await patch('privateCreator', key, { isVisible: false }).expect(200);
        await patch('privateCreator', key, publicly).expect(200);
        await patch('privateCreator', key, { isVisible: true }).expect(403);
        await api.http().get(contestUrl(key)).expect(404);
      },
    );

    it('lets a visible contest drop one privacy flag while the other still hides it', async () => {
      const { key } = dataOf<{ key: string }>(
        await create('privateCreator', {
          isVisible: true,
          isPrivate: true,
          isOrganizationPrivate: true,
        }).expect(201),
      );
      await patch('privateCreator', key, { isPrivate: false }).expect(200);
      await patch('privateCreator', key, {
        isOrganizationPrivate: false,
      }).expect(403);
    });

    it('refuses a visibility edit whose flags changed after its gate ran, so two edits cannot combine into a publish', async () => {
      const { key } = dataOf<{ key: string }>(
        await create('privateCreator', { isPrivate: true }).expect(201),
      );
      const editFields = api.app.get(ContestEditFieldsService);
      const toFields = editFields.toFields.bind(editFields);
      const spy = jest
        .spyOn(editFields, 'toFields')
        .mockImplementationOnce(async (...args) => {
          const fields = await toFields(...args);
          // The concurrent edit `{ isVisible: true }` lands after this one's gate.
          await api.contests.updateOne({ key }, { isVisible: true });
          return fields;
        });
      await patch('privateCreator', key, { isPrivate: false })
        .expect(409)
        .expect(errorCode('conflict'));
      spy.mockRestore();
      await api.http().get(contestUrl(key)).expect(404);
    });
  });

  describe('list and detail', () => {
    it('counts the participations for an editor and writes a drifted count back', async () => {
      const contest = await createContest(api, {
        authors: [users.codeless._id],
        userCount: 0,
        virtualCount: 5,
      });
      await joinParticipation(api, contest._id, users.dave._id);
      await joinParticipation(api, contest._id, users.erin._id);
      await joinParticipation(api, contest._id, users.frank._id, {
        virtual: 1,
      });
      await joinParticipation(api, contest._id, users.plain._id, {
        virtual: -1,
      });

      expect(await detail(contest.key, 'plain')).toMatchObject({
        userCount: 0,
        virtualCount: 5,
      });
      expect(await detail(contest.key, 'codeless')).toMatchObject({
        userCount: 2,
        virtualCount: 1,
      });
      expect(await detail(contest.key)).toMatchObject({
        userCount: 2,
        virtualCount: 1,
      });
    });

    it('names the organizations an organization-private contest is restricted to, hiding unlisted ones from non-members', async () => {
      const listed = await createOrganization(api, { slug: 'tagged_open' }, [
        users.dave._id,
      ]);
      const unlisted = await createOrganization(
        api,
        { slug: 'tagged_hidden', isUnlisted: true },
        [users.dave._id],
      );
      const restricted = await createContest(api, {
        isOrganizationPrivate: true,
        organizations: [listed._id, unlisted._id],
        authors: [users.author._id],
      });
      const unrestricted = await createContest(api, {
        organizations: [listed._id],
      });
      const slugsOf = async (key: string, who: string) => {
        const [row] = dataOf<ContestListItemResponse[]>(
          await authed(
            api.http().get(`${CONTESTS}?search=${key}`),
            sessions[who],
          ).expect(200),
        ).filter((item) => item.key === key);
        const fromDetail = (await detail(key, who)).organizations;
        expect(row.organizations).toEqual(fromDetail);
        return fromDetail.map((organization) => organization.slug);
      };

      expect(await slugsOf(restricted.key, 'dave')).toEqual([
        'tagged_open',
        'tagged_hidden',
      ]);
      expect(await slugsOf(restricted.key, 'author')).toEqual(['tagged_open']);
      expect((await detail(restricted.key, 'dave')).organizations[0]).toEqual({
        slug: 'tagged_open',
        name: listed.name,
      });
      expect(await slugsOf(unrestricted.key, 'dave')).toEqual([]);
    });

    it('lists visible contests by phase, tag, rating and search, newest first', async () => {
      const tag = `t${Date.now() % 100000}`;
      const past = await createContest(api, {
        name: 'Past Cup',
        startTime: hoursFromNow(-9),
        endTime: hoursFromNow(-8),
        tags: [tag],
      });
      const live = await createContest(api, {
        name: 'Live Cup',
        tags: [tag],
        isRated: true,
      });
      const future = await createContest(api, {
        name: 'Future Cup Đồng Đội',
        startTime: hoursFromNow(5),
        endTime: hoursFromNow(6),
        tags: [tag],
      });
      await createContest(api, {
        name: 'Hidden Cup',
        isVisible: false,
        tags: [tag],
      });
      const keysOf = async (query: string) =>
        dataOf<ContestListItemResponse[]>(
          await api.http().get(`${CONTESTS}?tag=${tag}${query}`).expect(200),
        ).map((contest) => contest.key);
      expect(await keysOf('')).toEqual([future.key, live.key, past.key]);
      expect(await keysOf('&phase=running')).toEqual([live.key]);
      expect(await keysOf('&phase=upcoming')).toEqual([future.key]);
      expect(await keysOf('&phase=ended')).toEqual([past.key]);
      expect(await keysOf('&rated=true')).toEqual([live.key]);
      expect(await keysOf('&search=fUtUrE')).toEqual([future.key]);
      expect(await keysOf('&q=fUtUrE')).toEqual([future.key]);
      expect(await keysOf('&search=dong%20doi')).toEqual([future.key]);
      // q and search both apply; neither reaches the hidden contest.
      expect(await keysOf('&q=Cup&search=fut')).toEqual([future.key]);
      expect(await keysOf('&q=Hidden')).toEqual([]);
      expect(await keysOf('&search=Hidden&q=Cup')).toEqual([]);
      expect(await keysOf(`&q=${encodeURIComponent('.*')}`)).toEqual([]);
      const page = await api
        .http()
        .get(`${CONTESTS}?tag=${tag}&pageSize=2&page=2`)
        .expect(200);
      expect((page.body as { meta: { total: number } }).meta.total).toBe(3);
      expect(
        dataOf<ContestListItemResponse[]>(page).map((contest) => contest.key),
      ).toEqual([past.key]);
    });

    it('hides an invisible contest as 404 and its problems until it ends, unless the viewer edits it', async () => {
      const hidden = await createContest(api, { isVisible: false });
      await api
        .http()
        .get(contestUrl(hidden.key))
        .expect(404)
        .expect(errorCode('not_found'));
      await api.http().get(contestUrl('NOT_A_KEY')).expect(404);
      const problemsOf = [
        contestProblem(problems.open._id, 0),
        contestProblem(problems.secret._id, 1),
      ];
      const running = await createContest(api, {
        problems: problemsOf,
        authors: [users.creator._id],
        labelStyle: 'alpha',
      });
      expect((await detail(running.key, 'plain')).problems).toBeNull();
      expect(
        (await detail(running.key, 'creator')).problems?.map((problem) => [
          problem.label,
          problem.code,
        ]),
      ).toEqual([
        ['A', 'open'],
        ['B', 'secret'],
      ]);
      const ended = await createContest(api, {
        problems: problemsOf,
        startTime: hoursFromNow(-5),
        endTime: hoursFromNow(-1),
      });
      expect((await detail(ended.key)).problems).toHaveLength(2);
      expect((await detail(ended.key)).settings).toBeNull();
    });

    it('shows problems to testers, to participants in the contest and to authors without edit permission', async () => {
      const problemsOf = [contestProblem(problems.open._id, 0)];
      const contest = await createContest(api, {
        problems: problemsOf,
        testers: [users.tester._id],
        authors: [users.author._id],
      });
      const tester = await detail(contest.key, 'tester');
      expect([tester.viewer.isTester, tester.problems]).toEqual([
        true,
        expect.any(Array),
      ]);
      const author = await detail(contest.key, 'author');
      expect([author.viewer.isEditor, author.viewer.canEdit]).toEqual([
        true,
        false,
      ]);
      expect(author.problems).toHaveLength(1);

      expect((await detail(contest.key, 'plain')).problems).toBeNull();
      const joined = await joinParticipation(api, contest._id, users.plain._id);
      const elsewhere = await createContest(api);
      const other = await joinParticipation(
        api,
        elsewhere._id,
        users.plain._id,
      );
      await makeCurrent(api, users.plain._id, other._id);
      expect((await detail(contest.key, 'plain')).viewer.inContest).toBe(false);
      expect((await detail(contest.key, 'plain')).problems).toBeNull();
      await makeCurrent(api, users.plain._id, joined._id);
      const inside = await detail(contest.key, 'plain');
      expect(inside.viewer.inContest).toBe(true);
      expect(inside.problems).toHaveLength(1);
      await makeCurrent(api, users.plain._id, null);
    });

    it('tells a viewer about their live participation', async () => {
      const contest = await createContest(api);
      await joinParticipation(api, contest._id, users.plain._id);
      expect(
        (await detail(contest.key, 'plain')).viewer.liveParticipation,
      ).toMatchObject({ virtual: 0, isRegistered: false });
    });

    it('reads the settings back to editors only: usernames, flags and output prefixes, never a code', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        pushAnnouncements: true,
        rankingAccessCodeHash: sha256('ranking'),
        curators: [users.tester._id, users.author._id],
        bannedUsers: [users.plain._id],
        privateContestants: [users.dave._id],
        viewContestScoreboard: [users.erin._id],
        rateExclude: [users.frank._id, users.dave._id],
        problems: [
          contestProblem(problems.second._id, 1),
          contestProblem(problems.open._id, 0, { outputPrefixOverride: 7 }),
        ],
      });
      const editor = await detail(contest.key, 'creator');
      expect(editor.settings).toMatchObject({
        pushAnnouncements: true,
        hasRankingAccessCode: true,
        curators: [users.tester._id, users.author._id],
        bannedUsers: [users.plain._id],
        problemOutputPrefixes: [
          { problemId: problems.open._id, outputPrefixOverride: 7 },
          { problemId: problems.second._id, outputPrefixOverride: null },
        ],
      });
      expect(editor.settings!.users).toHaveLength(6);
      expect(editor.settings!.users).toEqual(
        expect.arrayContaining([
          { id: users.tester._id, username: 'tester', rating: null },
          { id: users.author._id, username: 'author', rating: null },
          { id: users.plain._id, username: 'plain', rating: null },
          { id: users.dave._id, username: 'dave', rating: null },
          { id: users.erin._id, username: 'erin', rating: null },
          { id: users.frank._id, username: 'frank', rating: null },
        ]),
      );
      expect(JSON.stringify(editor)).not.toContain(sha256('ranking'));

      const plain = await detail(contest.key, 'plain');
      expect(plain.settings).toBeNull();
      expect(plain.requiresRankingAccessCode).toBe(true);
      const [row] = dataOf<ContestListItemResponse[]>(
        await api.http().get(`${CONTESTS}?search=${contest.key}`).expect(200),
      ).filter((listed) => listed.key === contest.key);
      expect(row.requiresRankingAccessCode).toBe(true);
    });

    it('sets balloons and the volunteer list, reads them back to editors, and refuses an unknown volunteer', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      await patch('creator', contest.key, {
        balloons: true,
        balloonStaff: [users.dave._id],
      }).expect(200);
      const settings = (await detail(contest.key, 'creator')).settings!;
      expect(settings).toMatchObject({
        balloons: true,
        balloonStaff: [users.dave._id],
      });
      expect(settings.users).toEqual(
        expect.arrayContaining([
          { id: users.dave._id, username: 'dave', rating: null },
        ]),
      );
      expect((await detail(contest.key, 'plain')).settings).toBeNull();
      await patch('creator', contest.key, { balloonStaff: [newId()] }).expect(
        400,
      );
      await patch('plain', contest.key, { balloons: false }).expect(403);
    });

    it('reads no settings users for a non-editor', async () => {
      const usersReadsOf = async (key: string) =>
        (
          await profileQueries(api.db, () =>
            authed(api.http().get(contestUrl(key)), sessions.plain).expect(200),
          )
        ).filter(
          // Reads only: the activity buffer's lastAccess writes for earlier requests can land inside the window.
          ({ collection, operation }) =>
            collection === 'users' && operation === 'query',
        ).length;
      const bare = await createContest(api);
      const named = await createContest(api, {
        curators: [users.tester._id, users.author._id],
        bannedUsers: [users.plain._id],
      });
      expect(await usersReadsOf(named.key)).toBe(await usersReadsOf(bare.key));
    });

    it('answers false for the ranking access code when the contest has none', async () => {
      const open = await createContest(api, { authors: [users.creator._id] });
      const editor = await detail(open.key, 'creator');
      expect(editor.requiresRankingAccessCode).toBe(false);
      expect(editor.settings).toMatchObject({
        hasRankingAccessCode: false,
        pushAnnouncements: false,
        problemOutputPrefixes: [],
        users: [],
      });
      const [row] = dataOf<ContestListItemResponse[]>(
        await api.http().get(`${CONTESTS}?search=${open.key}`).expect(200),
      ).filter((listed) => listed.key === open.key);
      expect(row.requiresRankingAccessCode).toBe(false);
    });
  });

  describe('edit', () => {
    it('keeps a stored format config across edits that keep the format', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        formatName: 'icpc',
        formatConfig: { penalty: 10 },
      });
      const storedConfig = async () =>
        (await api.contests.findById(contest._id).lean())!.formatConfig;
      await patch('creator', contest.key, { name: 'Renamed' }).expect(200);
      expect(await storedConfig()).toMatchObject({ penalty: 10 });
      await patch('creator', contest.key, { formatName: 'icpc' }).expect(200);
      expect(await storedConfig()).toMatchObject({ penalty: 10 });
    });

    it('stores a sent date, clears it on null and leaves unsent dates alone', async () => {
      const registrationEnd = hoursFromNow(0.5);
      const contest = await createContest(api, {
        authors: [users.creator._id],
        registrationEnd,
      });
      const storedEnd = async () =>
        (await api.contests.findById(contest._id).lean())!.registrationEnd;
      await patch('creator', contest.key, { name: 'Renamed' }).expect(200);
      expect(await storedEnd()).toEqual(registrationEnd);
      const moved = hoursFromNow(1);
      await patch('creator', contest.key, {
        registrationEnd: moved.toISOString(),
      }).expect(200);
      expect(await storedEnd()).toEqual(moved);
      await patch('creator', contest.key, { registrationEnd: null }).expect(
        200,
      );
      expect(await storedEnd()).toBeNull();
    });

    it('lets only contest editors edit', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      await patch('plain', contest.key, { name: 'Mine' })
        .expect(403)
        .expect(errorCode('forbidden'));
      await patch('creator', contest.key, { name: 'Renamed' }).expect(200);
      expect((await detail(contest.key)).name).toBe('Renamed');
    });

    it('takes preview and logo images as a URL or site path only', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      for (const image of ['javascript:alert(1)', '//evil.test/a.png', 'a b'])
        await patch('creator', contest.key, {
          logoOverrideImage: image,
        }).expect(400);
      await patch('creator', contest.key, {
        ogImage: 'https://cdn.test/og.png',
        logoOverrideImage: '/media/logo.png',
      }).expect(200);
      const shown = await detail(contest.key);
      expect(shown.logoOverrideImage).toBe('/media/logo.png');
      // The preview image is an editor setting; the logo shows to everyone in the contest.
      expect(shown.settings).toBeNull();
    });

    it('refuses null on non-nullable fields and keeps the contest unchanged', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      const response = await patch('creator', contest.key, {
        name: null,
        isRated: null,
        timeLimit: null,
      }).expect(400);
      expect(
        Object.keys(
          (response.body as { error: { fields: object } }).error.fields,
        ).sort(),
      ).toEqual(['isRated', 'name']);
      expect((await detail(contest.key)).name).toBe(contest.name);
      await patch('creator', contest.key, { timeLimit: null }).expect(200);
    });

    it('refuses null partial and isPretested inside problems on create and update', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      for (const field of ['partial', 'isPretested'])
        for (const response of [
          create('creator', {
            problems: [
              { problem: problems.open._id, points: 5, [field]: null },
            ],
          }),
          patch('creator', contest.key, {
            problems: [
              { problem: problems.open._id, points: 5, [field]: null },
            ],
          }),
        ])
          await response.expect(400).expect(errorCode('validation_failed'));
      await patch('creator', contest.key, {
        problems: [{ problem: problems.open._id, points: 5 }],
      }).expect(200);
    });

    it('keeps the request order of problems and gates the access code on its permission', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id, users.codeless._id],
      });
      const ordered = [problems.second._id, problems.open._id];
      await patch('creator', contest.key, {
        problems: ordered.map((problem) => ({ problem, points: 1 })),
      }).expect(200);
      const shown = (await detail(contest.key, 'creator')).problems!;
      expect(
        shown.map((problem) => [problem.label, problem.problemId]),
      ).toEqual([
        ['1', ordered[0]],
        ['2', ordered[1]],
      ]);
      await patch('codeless', contest.key, { accessCode: 'x' })
        .expect(403)
        .expect(errorCode('forbidden'));
      await patch('codeless', contest.key, { accessCode: '' }).expect(200);
    });

    it("queues a rescore on an editor's request only", async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      await authed(
        api.http().post(contestUrl(contest.key, '/rescore')),
        sessions.plain,
      ).expect(403);
      expect(
        dataOf<{ queued: boolean }>(
          await authed(
            api.http().post(contestUrl(contest.key, '/rescore')),
            sessions.creator,
          ).expect(202),
        ),
      ).toEqual({ queued: true });
      expect(
        (await rescores.getJobs(['waiting'])).map((job) => job.data.contestId),
      ).toEqual([contest._id]);
    });

    it('queues a rescore only when scoring changes', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      await patch('creator', contest.key, {
        name: 'Same scoring',
        summary: 'x',
      }).expect(200);
      expect(await rescores.getJobs(['waiting'])).toHaveLength(0);
      await patch('creator', contest.key, { formatName: 'icpc' }).expect(200);
      await patch('creator', contest.key, {
        problems: [{ problem: problems.open._id, points: 10 }],
      }).expect(200);
      await patch('creator', contest.key, { pointsPrecision: 1 }).expect(200);
      await patch('creator', contest.key, { frozenLastMinutes: 30 }).expect(
        200,
      );
      const jobs = await rescores.getJobs(['waiting']);
      expect(jobs.map((job) => job.data.contestId)).toEqual(
        Array(4).fill(contest._id),
      );
      // The new format's defaults replace the previous config.
      expect(
        (await api.contests.findById(contest._id).lean())!.formatConfig,
      ).toEqual({ penalty: 20 });
    });

    it('keeps the rescore of a stored scoring edit when Redis fails after the save', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      const failing = jest
        .spyOn(api.app.get<Redis>(REDIS), 'multi')
        .mockImplementationOnce(() => {
          throw new Error('Redis is away');
        });
      await patch('creator', contest.key, { pointsPrecision: 1 });
      failing.mockRestore();
      expect(
        (await rescores.getJobs(['waiting'])).map((job) => job.data.contestId),
      ).toEqual([contest._id]);
    });

    it('stores no scoring edit whose rescore cannot be queued', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      const failing = jest
        .spyOn(rescores, 'add')
        .mockRejectedValueOnce(new Error('Redis is away'));
      await patch('creator', contest.key, { pointsPrecision: 1 }).expect(500);
      failing.mockRestore();
      expect(
        (await api.contests.findById(contest._id).lean())!.pointsPrecision,
      ).toBe(contest.pointsPrecision);
    });

    it('refuses an edit of the start when another editor moved the end meanwhile', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        startTime: hoursFromNow(8),
        endTime: hoursFromNow(12),
      });
      const repository = api.app.get(ContestsRepository);
      const update = repository.update.bind(repository);
      const overtaken = jest
        .spyOn(repository, 'update')
        .mockImplementationOnce(async (...args) => {
          await update(contest._id, { endTime: hoursFromNow(10) });
          return update(...args);
        });
      await patch('creator', contest.key, {
        startTime: hoursFromNow(11).toISOString(),
      })
        .expect(409)
        .expect(errorCode('conflict'));
      overtaken.mockRestore();
    });

    it('queues a rescore when the contest times move', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      await patch('creator', contest.key, {
        endTime: new Date(contest.endTime.getTime() + 3_600_000).toISOString(),
      }).expect(200);
      expect(
        (await rescores.getJobs(['waiting'])).map((job) => job.data.contestId),
      ).toEqual([contest._id]);
    });

    it('queues a rescore when a time limit is set or cleared, since a live row then starts at its join, and not when it only changes', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      const queued = async () =>
        (await rescores.getJobs(['waiting'])).map((job) => job.data.contestId);
      await patch('creator', contest.key, { timeLimit: 3600 }).expect(200);
      expect(await queued()).toEqual([contest._id]);
      await patch('creator', contest.key, { timeLimit: 7200 }).expect(200);
      expect(await queued()).toEqual([contest._id]);
      await patch('creator', contest.key, { timeLimit: null }).expect(200);
      expect(await queued()).toEqual([contest._id, contest._id]);
    });

    it('leaves the re-rating of a moved end to the rescore: the edit queues a rescore and no rating itself', async () => {
      const rated = await createContest(api, { authors: [users.creator._id] });
      const unrated = await createContest(api, {
        authors: [users.creator._id],
      });
      await api.ratings.create({
        user: users.plain._id,
        contest: rated._id,
        participation: newId(),
        contestEndTime: rated.endTime,
        rank: 1,
        rating: 1500,
        mean: 1500,
        performance: 1500,
        lastRated: new Date(),
      });
      const later = (contest: { endTime: Date }) => ({
        endTime: new Date(contest.endTime.getTime() + 3_600_000).toISOString(),
      });
      await patch('creator', unrated.key, later(unrated)).expect(200);
      await patch('creator', rated.key, later(rated)).expect(200);
      expect(await ratingQueue.getJobs(['waiting'])).toHaveLength(0);
      expect(
        (await rescores.getJobs(['waiting']))
          .map((job) => job.data.contestId)
          .sort(),
      ).toEqual([unrated._id, rated._id].sort());
    });

    it('answers 409 when leaving final_submission while the contest holds pending submissions', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        formatName: 'final_submission',
        formatConfig: { autoJudge: true },
      });
      await patch('creator', contest.key, { formatName: 'ioi' }).expect(200);
      const pending = await createContest(api, {
        authors: [users.creator._id],
        formatName: 'final_submission',
        formatConfig: { autoJudge: true },
      });
      await seedSubmission(api, {
        user: users.plain._id,
        problem: problems.open._id,
        language: catalog.languages.cpp,
        contest: pending._id,
        status: 'PD',
        result: null,
      });
      await patch('creator', pending.key, { formatName: 'ioi' })
        .expect(409)
        .expect(errorCode('conflict'));
      await patch('creator', pending.key, { name: 'Still editable' }).expect(
        200,
      );
    });

    it('refuses to leave final_submission when a pending submission arrives during the save', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        formatName: 'final_submission',
        formatConfig: { autoJudge: true },
      });
      const repository = api.app.get(ContestsRepository);
      const update = repository.update.bind(repository);
      const arriving = jest
        .spyOn(repository, 'update')
        .mockImplementationOnce(async (...args) => {
          await seedSubmission(api, {
            user: users.plain._id,
            problem: problems.open._id,
            language: catalog.languages.cpp,
            contest: contest._id,
            status: 'PD',
            result: null,
          });
          return update(...args);
        });
      await patch('creator', contest.key, { formatName: 'ioi' })
        .expect(409)
        .expect(errorCode('conflict'));
      arriving.mockRestore();
      expect(
        (await api.contests.findById(contest._id).lean())!.formatName,
      ).toBe('final_submission');
    });

    it('lets final_submission be left once only rejected PD rows remain', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
        formatName: 'final_submission',
        formatConfig: { autoJudge: true },
      });
      await seedSubmission(api, {
        user: users.plain._id,
        problem: problems.open._id,
        language: catalog.languages.cpp,
        contest: contest._id,
        status: 'PD',
        result: 'RJ',
      });
      await patch('creator', contest.key, { formatName: 'ioi' }).expect(200);
    });

    it('rejects a null for a required field', async () => {
      const contest = await createContest(api, {
        authors: [users.creator._id],
      });
      expect(
        fieldsOf(
          await patch('creator', contest.key, { startTime: null }).expect(400),
        ),
      ).toEqual(['startTime']);
    });

    it('copies a new lock onto live submissions only (legacy set_locked_after)', async () => {
      const locker = await createUserWith(api, 'locker', {
        permissions: ['judge.edit_own_contest', 'judge.lock_contest'],
      });
      const session = await loginAs(api, locker._id);
      const contest = await createContest(api, {
        authors: [locker._id, users.creator._id],
      });
      const live = await joinParticipation(api, contest._id, users.plain._id);
      const virtual = await joinParticipation(
        api,
        contest._id,
        users.plain._id,
        { virtual: 1 },
      );
      const submissionIn = async (participationId: string) => {
        const submission = await seedSubmission(api, {
          user: users.plain._id,
          problem: problems.open._id,
          language: catalog.languages.cpp,
          contest: contest._id,
        });
        await api.contestSubmissions.create({
          _id: submission._id,
          participation: participationId,
          contest: contest._id,
          problem: problems.open._id,
        });
        return submission._id;
      };
      const liveId = await submissionIn(live._id);
      const virtualId = await submissionIn(virtual._id);
      const lockedAfter = hoursFromNow(10);
      await authed(api.http().patch(contestUrl(contest.key)), session)
        .send({ lockedAfter: lockedAfter.toISOString() })
        .expect(200);
      expect(
        (await api.submissions.findById(liveId).lean())!.lockedAfter,
      ).toEqual(lockedAfter);
      expect(
        (await api.submissions.findById(virtualId).lean())!.lockedAfter,
      ).toBeNull();
      // A copy that fails is repeated by saving the same lock again.
      const moved = hoursFromNow(20);
      const relock = () =>
        authed(api.http().patch(contestUrl(contest.key)), session).send({
          lockedAfter: moved.toISOString(),
        });
      const failing = jest
        .spyOn(api.app.get(ContestsRepository), 'propagateLock')
        .mockRejectedValueOnce(new Error('Mongo is away'));
      await relock().expect(500);
      failing.mockRestore();
      await relock().expect(200);
      expect(
        (await api.submissions.findById(liveId).lean())!.lockedAfter,
      ).toEqual(moved);
      await patch('creator', contest.key, { lockedAfter: null }).expect(403);
    });
  });
});
