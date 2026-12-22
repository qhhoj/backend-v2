import type { User } from '@libs/database';
import type {
  OrganizationDetailResponse,
  OrganizationListItemResponse,
} from '../src/modules/organizations/core/dto/organization.response';
import type { OrganizationRevisionResponse } from '../src/modules/organizations/editing/dto/organization-revision.response';
import { createOrganization, organizationUrl } from './organization-fixtures';
import {
  authed,
  createUserWith,
  loginAs,
  createProblem,
  seedCatalog,
} from './problem-fixtures';
import type { TestSession, Catalog } from './problem-fixtures';
import { dataOf, seedSubmission } from './submission-fixtures';
import { postUrl } from './community-fixtures';
import { setupApiTest, errorCode } from './setup';
import type { ApiTest } from './setup';
import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { AppError, REDIS } from '@libs/common';
import {
  newId,
  OrganizationCreditEntry,
  OrganizationJudgingCharge,
  OrganizationUsage,
  uuidStr,
} from '@libs/database';
import type Redis from 'ioredis';
import type { Model } from 'mongoose';
import { QuotaLedger } from '@libs/problems';
import { seedOrganizationWorld } from './organization-problem-fixtures';
import * as markup from '../src/modules/problems/editing/problem-markup';
import { ORGANIZATION_ABOUT_LIMIT } from '../src/modules/organizations/core/rate-limits';
import type { OrganizationWorld } from './organization-problem-fixtures';
import { contestProblem, createContest } from './contest-fixtures';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { clearOrganizationPointsPending, communityJobs } from '@libs/community';
import type { OrganizationPointsJob } from '@libs/community';

let api: ApiTest;

beforeAll(async () => {
  api = await setupApiTest();
});
afterAll(() => api.teardown());

{
  describe('organizations', () => {
    beforeAll(() => api.reset());
    const sessions: Record<string, TestSession> = {};
    const users: Record<string, { _id: string }> = {};
    const get = (url: string, session?: TestSession) =>
      session ? authed(api.http().get(url), session) : api.http().get(url);

    beforeAll(async () => {
      const roles: Array<[string, Partial<User>]> = [
        ['admin', {}],
        ['member', {}],
        ['outsider', {}],
        ['staff', { permissions: ['judge.edit_all_organization'] }],
      ];
      for (const [name, extra] of roles) {
        users[name] = await createUserWith(api, name, extra);
        sessions[name] = await loginAs(api, users[name]._id);
      }
      await createOrganization(
        api,
        {
          name: 'Alpha',
          slug: 'alpha',
          about: 'raw',
          aboutHtml: '<p>raw</p>',
          adminIds: [users.admin._id],
        },
        [users.member._id],
      );
      await createOrganization(
        api,
        { name: 'Beta', slug: 'beta', isUnlisted: true },
        [users.member._id],
      );
    });

    it('searches organizations by name, short name or slug, literally, without case or accents, never leaking unlisted ones', async () => {
      await createOrganization(api, {
        name: 'Oxford Club',
        slug: 'club-one',
        shortName: 'Ox Club',
      });
      await createOrganization(api, {
        name: 'Other',
        slug: 'club-two',
        shortName: 'OXF',
      });
      await createOrganization(api, {
        name: 'Trường Thứ Ba',
        slug: 'oxf-slug',
        shortName: 'Third',
      });
      await createOrganization(
        api,
        { name: 'Oxford Secret', slug: 'secret-club', isUnlisted: true },
        [users.member._id],
      );
      const slugsFor = async (search: string, session?: TestSession) =>
        dataOf<OrganizationListItemResponse[]>(
          await get(
            `/api/internal/organizations?search=${search}`,
            session,
          ).expect(200),
        )
          .map((item) => item.slug)
          .sort();
      expect(await slugsFor('oxf')).toEqual([
        'club-one',
        'club-two',
        'oxf-slug',
      ]);
      expect(await slugsFor('OXF')).toEqual([
        'club-one',
        'club-two',
        'oxf-slug',
      ]);
      expect(await slugsFor('truong%20thu')).toEqual(['oxf-slug']);
      expect(await slugsFor('oxf%00')).toEqual([]);
      expect(await slugsFor('oxf', sessions.member)).toEqual([
        'club-one',
        'club-two',
        'oxf-slug',
        'secret-club',
      ]);
      expect(await slugsFor('oxf', sessions.staff)).toEqual([
        'club-one',
        'club-two',
        'oxf-slug',
        'secret-club',
      ]);
      expect(await slugsFor('oxf', sessions.outsider)).toEqual([
        'club-one',
        'club-two',
        'oxf-slug',
      ]);
    });
  });
}

{
  interface Meter {
    used: number;
    limit: number;
    isNearLimit: boolean;
    isOver: boolean;
  }
  interface Usage {
    organization: { slug: string };
    credits: Meter;
    judging: Meter;
    storage: Meter;
    quota: {
      monthlyCredits: number | null;
      judgingMs: number | null;
      storageBytes: number | null;
    };
    costs: { problem: number; contest: number; dataPer10MiB: number };
    topProblems: Array<{
      code: string;
      name: string;
      ms: number;
      runs: number;
    }>;
    recent: Array<{
      reason: string;
      amount: number;
      actor: { id: string; username: string } | null;
    }>;
  }

  describe('organization usage', () => {
    beforeAll(() => api.reset());
    let catalog: Catalog;
    let usage: Model<OrganizationUsage>;
    let ledger: Model<OrganizationCreditEntry>;
    let month: string;
    let counter = 0;
    const get = (path: string, session: TestSession) =>
      authed(api.http().get(path), session);
    const usageUrl = (slug: string) =>
      `/api/internal/organizations/${slug}/usage`;
    const staff = async () => {
      counter += 1;
      const user = await createUserWith(api, `quotastaff${counter}`, {
        permissions: ['judge.edit_all_organization'],
      });
      return loginAs(api, user._id);
    };

    beforeAll(async () => {
      catalog = await seedCatalog(api);
      usage = api.app.get(getModelToken(OrganizationUsage.name));
      ledger = api.app.get(getModelToken(OrganizationCreditEntry.name));
      month = api.app.get(QuotaLedger).monthKeyOf(new Date());
    });

    it('shows an organization admin the credits, storage and recent spends', async () => {
      const world = await seedOrganizationWorld(api, {
        quotaMonthlyCredits: 100,
        quotaStorageBytes: 1000,
      });
      await usage.create({
        organization: world.organization._id,
        month,
        creditsUsed: 80,
      });
      const entry = (extra: object) =>
        ledger.create({
          organization: world.organization._id,
          month,
          ref: 'p1',
          ...extra,
        });
      await entry({ reason: 'problem', amount: 10 });
      await entry({ reason: 'refund', amount: -10 });
      counter += 1;
      await createProblem(api, catalog, {
        code: `use${counter}`,
        isOrganizationPrivate: true,
        organizations: [world.organization._id],
        dataBytes: 900,
      });
      const body = dataOf<Usage>(
        await get(
          usageUrl(world.organization.slug),
          world.admin.session,
        ).expect(200),
      );
      expect(body.credits).toEqual({
        used: 80,
        limit: 100,
        isNearLimit: true,
        isOver: false,
      });
      expect(body.storage).toEqual({
        used: 900,
        limit: 1000,
        isNearLimit: true,
        isOver: false,
      });
      expect(body.quota).toEqual({
        monthlyCredits: 100,
        judgingMs: null,
        storageBytes: 1000,
      });
      expect(body.recent.map((item) => [item.reason, item.amount])).toEqual([
        ['refund', -10],
        ['problem', 10],
      ]);
    });

    it('gives the credit prices from the quota.cost settings', async () => {
      const world = await seedOrganizationWorld(api);
      await api.setSetting('quota.cost.problem', 7);
      await api.setSetting('quota.cost.contest', 13);
      await api.setSetting('quota.cost.dataPer10MiB', 3);
      try {
        const body = dataOf<Usage>(
          await get(
            usageUrl(world.organization.slug),
            world.admin.session,
          ).expect(200),
        );
        expect(body.costs).toEqual({
          problem: 7,
          contest: 13,
          dataPer10MiB: 3,
        });
      } finally {
        await api.setSetting('quota.cost.problem', 10);
        await api.setSetting('quota.cost.contest', 20);
        await api.setSetting('quota.cost.dataPer10MiB', 1);
      }
    });

    it.each(['enforce', 'warn'])(
      'reports every meter full and over at limit 0 with nothing used (%s mode)',
      async (mode) => {
        await api.setSetting('quota.enforce', mode);
        const world = await seedOrganizationWorld(api, {
          quotaMonthlyCredits: 0,
          quotaJudgingMs: 0,
          quotaStorageBytes: 0,
        });
        const body = dataOf<Usage>(
          await get(
            usageUrl(world.organization.slug),
            world.admin.session,
          ).expect(200),
        );
        const full = { used: 0, limit: 0, isNearLimit: true, isOver: true };
        expect(body.credits).toEqual(full);
        expect(body.judging).toEqual(full);
        expect(body.storage).toEqual(full);
      },
    );

    it('names who spent each credit entry, and gives null for a system entry or a user that vanished', async () => {
      const world = await seedOrganizationWorld(api);
      counter += 1;
      const spender = await createUserWith(api, `spender${counter}`);
      const entry = (extra: object) =>
        ledger.create({
          organization: world.organization._id,
          month,
          ref: 'p1',
          ...extra,
        });
      await entry({ reason: 'problem', amount: 10, user: spender._id });
      await entry({ reason: 'refund', amount: -10, user: null });
      await entry({
        reason: 'upload',
        amount: 3,
        user: '00000000-0000-7000-8000-00000000dead',
      });
      const body = dataOf<Usage>(
        await get(
          usageUrl(world.organization.slug),
          world.admin.session,
        ).expect(200),
      );
      expect(body.recent.map((item) => [item.reason, item.actor])).toEqual([
        ['upload', null],
        ['refund', null],
        ['problem', { id: spender._id, username: spender.username }],
      ]);
    });

    it('lets only edit_all_organization change a quota, and null goes back to the default', async () => {
      const world = await seedOrganizationWorld(api);
      const path = `/api/internal/organizations/${world.organization.slug}/quota`;
      const patch = (body: object, session: TestSession) =>
        authed(api.http().patch(path), session).send(body);
      await patch({ quotaMonthlyCredits: 5 }, world.admin.session)
        .expect(403)
        .expect(errorCode('forbidden'));
      const session = await staff();
      const log = jest.spyOn(Logger.prototype, 'log');
      const changed = dataOf<Usage>(
        await patch(
          { quotaMonthlyCredits: 5, quotaStorageBytes: 2048 },
          session,
        ).expect(200),
      );
      expect(changed.credits.limit).toBe(5);
      expect(changed.storage.limit).toBe(2048);
      const lines = log.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes('organization.quota.changed'));
      log.mockRestore();
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({
        organization: world.organization._id,
        after: { quotaMonthlyCredits: 5, quotaStorageBytes: 2048 },
      });
      const reset = dataOf<Usage>(
        await patch({ quotaMonthlyCredits: null }, session).expect(200),
      );
      expect(reset.credits.limit).toBe(200);
      expect(reset.storage.limit).toBe(2048);
      await patch({ quotaMonthlyCredits: -1 }, session).expect(400);
    });

    describe('judging time', () => {
      let charges: Model<OrganizationJudgingCharge>;
      const charge = (
        organization: string,
        ms: number,
        extra: Partial<OrganizationJudgingCharge> = {},
      ) =>
        charges.create({
          organization,
          month,
          submission: newId(),
          generation: 1,
          problem: newId(),
          user: newId(),
          status: 'D',
          ms,
          ...extra,
        });

      beforeAll(() => {
        charges = api.app.get(getModelToken(OrganizationJudgingCharge.name));
      });

      it("meters the month's charges and lists the five problems that used the most", async () => {
        const world = await seedOrganizationWorld(api, {
          quotaJudgingMs: 50_000,
        });
        const organization = world.organization._id;
        const problems: Array<{ _id: string; code: string; name: string }> = [];
        for (let index = 0; index < 6; index += 1) {
          counter += 1;
          problems.push(
            await createProblem(api, catalog, {
              code: `judged${counter}`,
              isOrganizationPrivate: true,
              organizations: [organization],
            }),
          );
        }
        const runs: Array<[number, number]> = [
          [0, 1000],
          [1, 6000],
          [2, 3000],
          [3, 1500],
          [3, 500],
          [4, 5000],
          [5, 4000],
        ];
        for (const [index, ms] of runs)
          await charge(organization, ms, { problem: problems[index]._id });
        // A problem without a row counts but takes no row of the table.
        await charge(organization, 9000);
        // nor does one the admin cannot see, however much it used
        const hidden = await createProblem(api, catalog, {
          code: `judged${(counter += 1)}`,
          isPublic: false,
          organizations: [organization],
          authors: [world.member.user._id],
        });
        await charge(organization, 7000, { problem: hidden._id });
        // another month and another organization are not this meter's
        await charge(organization, 50_000, { month: '2000-01' });
        await charge((await createOrganization(api))._id, 50_000);

        const body = dataOf<Usage>(
          await get(
            usageUrl(world.organization.slug),
            world.admin.session,
          ).expect(200),
        );
        expect(body.judging).toEqual({
          used: 37_000,
          limit: 50_000,
          isNearLimit: false,
          isOver: false,
        });
        expect(body.quota.judgingMs).toBe(50_000);
        const entry = (index: number, ms: number, count = 1) => ({
          code: problems[index].code,
          name: problems[index].name,
          ms,
          runs: count,
        });
        expect(body.topProblems).toEqual([
          entry(1, 6000),
          entry(4, 5000),
          entry(5, 4000),
          entry(2, 3000),
          entry(3, 2000, 2),
        ]);
      });

      it('sorts the staff overview by judging time used, heaviest first', async () => {
        const [idle, busy, middling] = [
          await createOrganization(api),
          await createOrganization(api, { quotaJudgingMs: 9000 }),
          await createOrganization(api),
        ];
        await charge(busy._id, 4000);
        await charge(busy._id, 3000);
        await charge(middling._id, 2000);
        const session = await staff();
        const rows = dataOf<
          Array<{ slug: string; judgingUsed: number; judgingLimit: number }>
        >(
          await get(
            '/api/internal/organizations/usage?sort=judging&pageSize=100',
            session,
          ).expect(200),
        );
        const slugs = [idle.slug, busy.slug, middling.slug];
        expect(
          rows
            .filter((row) => slugs.includes(row.slug))
            .map((row) => [row.slug, row.judgingUsed, row.judgingLimit]),
        ).toEqual([
          [busy.slug, 7000, 9000],
          [middling.slug, 2000, 36_000_000],
          [idle.slug, 0, 36_000_000],
        ]);
      });

      it('lets staff set the judging cap, and null falls back to the site setting', async () => {
        const world = await seedOrganizationWorld(api);
        const path = `/api/internal/organizations/${world.organization.slug}/quota`;
        const session = await staff();
        const patch = (body: object) =>
          authed(api.http().patch(path), session).send(body);
        await api.setSetting('quota.defaultJudgingMs', 7_200_000);
        try {
          const changed = dataOf<Usage>(
            await patch({ quotaJudgingMs: 3_600_000 }).expect(200),
          );
          expect(changed.judging.limit).toBe(3_600_000);
          expect(changed.quota.judgingMs).toBe(3_600_000);
          const reset = dataOf<Usage>(
            await patch({ quotaJudgingMs: null }).expect(200),
          );
          expect(reset.judging.limit).toBe(7_200_000);
          expect(reset.quota.judgingMs).toBeNull();
          await patch({ quotaJudgingMs: -1 }).expect(400);
          await patch({ quotaJudgingMs: 36_000_000_001 }).expect(400);
          await patch({ quotaJudgingMs: 1.5 }).expect(400);
        } finally {
          await api.setSetting('quota.defaultJudgingMs', 36_000_000);
        }
      });
    });
  });
}

{
  describe('organization editing and membership', () => {
    beforeAll(() => api.reset());
    let queue: Queue<OrganizationPointsJob>;
    let userCount = 0;
    const post = (url: string, session: TestSession, body: object = {}) =>
      authed(api.http().post(url), session).send(body);
    const patch = (url: string, session: TestSession, body: object) =>
      authed(api.http().patch(url), session).send(body);
    const get = (url: string, session: TestSession) =>
      authed(api.http().get(url), session);
    const person = async (extra: Partial<User> = {}) => {
      userCount += 1;
      const user = await createUserWith(api, `member${userCount}`, extra);
      return { user, session: await loginAs(api, user._id) };
    };
    const membershipsOf = async (userId: string) =>
      (
        (await api.users.findById(userId, { organizations: 1 }).lean())!
          .organizations ?? []
      ).map(uuidStr);
    const queuedFor = async () =>
      (await queue.getJobs(['waiting'])).map((job) => job.data.organizationId);
    const issueCode =
      (code: string) =>
      ({ body }: { body: { error: { issues?: { code: string }[] } } }) =>
        expect(body.error.issues?.map((issue) => issue.code)).toContain(code);

    beforeAll(() => {
      queue = api.app.get(
        getQueueToken(communityJobs.organizationPoints.queue),
      );
    });
    beforeEach(async () => {
      await queue.drain();
      const redis = api.app.get<Redis>(REDIS);
      const pending = await redis.keys('organization-points:pending:*');
      if (pending.length) await redis.del(...pending);
    });

    it('creates an unlisted organization with the creator as admin, member and Org Admin', async () => {
      const group = await api.groups.create({
        name: 'Org Admin',
        permissions: ['judge.edit_organization_post'],
      });
      const { user, session } = await person({
        permissions: ['judge.add_organization'],
      });
      const created = dataOf<OrganizationDetailResponse>(
        await post('/api/internal/organizations', session, {
          name: 'A very long organization',
          slug: 'averyveryverylongslug_x',
          about: '<b>hi</b>',
          isOpen: true,
        }).expect(201),
      );
      expect(created).toMatchObject({
        slug: 'averyveryverylongslug_x',
        shortName: 'averyveryverylongslu',
        isUnlisted: true,
        isOpen: true,
        viewer: { isMember: true, canAdminister: true },
      });
      expect(created.aboutHtml).toContain('&lt;b&gt;hi&lt;/b&gt;');
      expect(await membershipsOf(user._id)).toEqual([created.id]);
      expect(
        (await api.users.findById(user._id).lean())!.groups.map(uuidStr),
      ).toEqual([group._id]);
      expect(await queuedFor()).toEqual([created.id]);
    });

    it('gives the creator the configured role, not an admin promoted later, and takes it back on demotion', async () => {
      const role = await api.groups.create({ name: 'Organization staff' });
      await api.setSetting('organization.adminRoleId', role._id);
      try {
        const { user: owner, session } = await person({
          permissions: ['judge.add_organization'],
        });
        const { user: helper } = await person();
        const rolesOf = async (id: string) =>
          (await api.users.findById(id).lean())!.groups.map(uuidStr);
        const created = dataOf<{ slug: string }>(
          await post('/api/internal/organizations', session, {
            name: 'Roles',
            slug: 'roles-org',
          }).expect(201),
        );
        expect(await rolesOf(owner._id)).toEqual([role._id]);
        await api.users.updateOne(
          { _id: helper._id },
          {
            $push: {
              organizations: (await api.organizations.findOne({
                slug: created.slug,
              }))!._id,
            },
          },
        );
        const url = organizationUrl(created.slug);
        await patch(url, session, { adminIds: [owner._id, helper._id] }).expect(
          200,
        );
        expect(await rolesOf(helper._id)).toEqual([]);
        await patch(url, session, { adminIds: [helper._id] }).expect(200);
        expect(await rolesOf(owner._id)).toEqual([]);
      } finally {
        await api.setSetting('organization.adminRoleId', '');
      }
    });

    it('caps admin roles at three unless the acting user has spam_organization', async () => {
      const { user, session } = await person({
        permissions: ['judge.add_organization'],
      });
      for (let index = 0; index < 3; index++)
        await createOrganization(api, { adminIds: [user._id] });
      await post('/api/internal/organizations', session, {
        name: 'Fourth',
        slug: 'fourth',
      })
        .expect(403)
        .expect(issueCode('admin_cap'));
      await api.users.updateOne(
        { _id: user._id },
        { $push: { permissions: 'judge.spam_organization' } },
      );
      await post('/api/internal/organizations', session, {
        name: 'Fourth',
        slug: 'fourth',
      }).expect(201);
      const { user: busy } = await person();
      for (let index = 0; index < 3; index++)
        await createOrganization(api, { adminIds: [busy._id] });
      const { user: owner, session: ownerSession } = await person();
      const organization = await createOrganization(
        api,
        { adminIds: [owner._id] },
        [busy._id],
      );
      await patch(organizationUrl(organization.slug), ownerSession, {
        adminIds: [owner._id, busy._id],
      })
        .expect(400)
        .expect(issueCode('admin_cap'));
    });

    it('lets only staff change isUnlisted, slots and shortName; admins may change isOpen', async () => {
      const { user: owner, session: ownerSession } = await person();
      const organization = await createOrganization(api, {
        adminIds: [owner._id],
      });
      await patch(organizationUrl(organization.slug), ownerSession, {
        isUnlisted: true,
      }).expect(403);
      await patch(organizationUrl(organization.slug), ownerSession, {
        isOpen: false,
        name: 'Renamed',
      }).expect(200);
      const { session: staff } = await person({
        permissions: ['judge.edit_all_organization'],
      });
      await patch(organizationUrl(organization.slug), staff, {
        isUnlisted: true,
        slots: 2,
        shortName: 'short',
      }).expect(200);
      expect(
        await api.organizations.findById(organization._id).lean(),
      ).toMatchObject({
        name: 'Renamed',
        isOpen: false,
        isUnlisted: true,
        slots: 2,
        shortName: 'short',
      });
      const { session: outsider } = await person();
      await patch(organizationUrl(organization.slug), outsider, {
        name: 'Hijack',
      }).expect(403);
      await patch(organizationUrl('missing'), outsider, {
        name: 'Hijack',
      }).expect(404);
    });

    it('lets only one of five parallel joins through at the open-organization cap', async () => {
      const { user, session } = await person();
      await createOrganization(api, {}, [user._id]);
      await createOrganization(api, {}, [user._id]);
      const targets = await Promise.all(
        Array.from({ length: 5 }, () => createOrganization(api)),
      );
      const statuses = (
        await Promise.all(
          targets.map((target) =>
            post(organizationUrl(target.slug, '/join'), session),
          ),
        )
      ).map((response) => response.status);
      expect(statuses.filter((status) => status === 204)).toHaveLength(1);
      expect(statuses.filter((status) => status === 409)).toHaveLength(4);
      expect(await membershipsOf(user._id)).toHaveLength(3);
    });

    it('never lets parallel joins past slots', async () => {
      const { user: seated } = await person();
      const organization = await createOrganization(api, { slots: 2 }, [
        seated._id,
      ]);
      const joiners = await Promise.all(
        Array.from({ length: 6 }, () => person()),
      );
      const responses = await Promise.all(
        joiners.map(({ session }) =>
          post(organizationUrl(organization.slug, '/join'), session),
        ),
      );
      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 204)).toHaveLength(1);
      expect(statuses.filter((status) => status === 409)).toHaveLength(5);
      expect(
        await api.users.countDocuments({ organizations: organization._id }),
      ).toBe(2);
    });

    it('leaves signups that nobody activated out of the slots and the member list', async () => {
      const organization = await createOrganization(api, { slots: 2 });
      const inactive = { isActive: false, organizations: [organization._id] };
      const deactivated = await createUserWith(api, 'deactivated', {
        ...inactive,
        lastLogin: new Date(),
      });
      for (const name of ['pending_a', 'pending_b'])
        await createUserWith(api, name, inactive);
      const { user: joiner, session } = await person();
      const { session: late } = await person();
      const join = organizationUrl(organization.slug, '/join');
      await post(join, session).expect(204);
      await post(join, late).expect(409).expect(issueCode('organization_full'));
      const rows = dataOf<{ id: string }[]>(
        await api
          .http()
          .get(organizationUrl(organization.slug, '/members'))
          .expect(200),
      );
      expect(rows.map(({ id }) => id).sort()).toEqual(
        [deactivated._id, joiner._id].sort(),
      );
    });

    it('refuses a new admin from outside a full organization, but promotes a member', async () => {
      const { user: owner, session } = await person();
      const { user: member } = await person();
      const { user: outsider } = await person();
      const { session: staff } = await person({
        permissions: ['judge.edit_all_organization'],
      });
      const organization = await createOrganization(
        api,
        { slots: 2, adminIds: [owner._id] },
        [member._id],
      );
      const url = organizationUrl(organization.slug);
      await patch(url, session, { adminIds: [owner._id, outsider._id] })
        .expect(422)
        .expect(issueCode('not_a_member'));
      await patch(url, staff, { adminIds: [owner._id, outsider._id] })
        .expect(409)
        .expect(issueCode('organization_full'));
      expect(await membershipsOf(outsider._id)).toEqual([]);
      expect(
        (await api.organizations.findById(organization._id).lean())!.adminIds,
      ).toHaveLength(1);
      await patch(url, session, { adminIds: [owner._id, member._id] }).expect(
        200,
      );
    });

    it('leaves and kicks members, never admins; only administrators kick', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { user: member, session: memberSession } = await person();
      const { user: other } = await person();
      const organization = await createOrganization(
        api,
        { adminIds: [owner._id] },
        [member._id, other._id],
      );
      await post(organizationUrl(organization.slug, '/leave'), ownerSession)
        .expect(409)
        .expect(issueCode('last_admin'));
      expect(await membershipsOf(owner._id)).toEqual([organization._id]);
      await post(organizationUrl(organization.slug, '/kick'), memberSession, {
        userId: other._id,
      }).expect(403);
      await post(organizationUrl(organization.slug, '/kick'), ownerSession, {
        userId: owner._id,
      }).expect(409);
      await post(organizationUrl(organization.slug, '/kick'), ownerSession, {
        userId: other._id,
      }).expect(204);
      await post(organizationUrl(organization.slug, '/kick'), ownerSession, {
        userId: other._id,
      }).expect(409);
      await post(
        organizationUrl(organization.slug, '/leave'),
        memberSession,
      ).expect(204);
      await post(
        organizationUrl(organization.slug, '/leave'),
        memberSession,
      ).expect(409);
      expect(await membershipsOf(member._id)).toEqual([]);
      const { session: staff } = await person({
        permissions: ['judge.edit_all_organization'],
      });
      const { user: third } = await person();
      await api.users.updateOne(
        { _id: third._id },
        { $push: { organizations: organization._id } },
      );
      await post(organizationUrl(organization.slug, '/kick'), staff, {
        userId: third._id,
      }).expect(204);
      // Leave, kick and kick collapse into the one waiting job.
      expect(await queuedFor()).toEqual([organization._id]);
      // The worker clears the flag when it starts, so a change meanwhile queues the next recompute.
      await clearOrganizationPointsPending(
        api.app.get<Redis>(REDIS),
        organization._id,
      );
      const { user: fourth } = await person();
      await api.users.updateOne(
        { _id: fourth._id },
        { $push: { organizations: organization._id } },
      );
      await post(organizationUrl(organization.slug, '/kick'), staff, {
        userId: fourth._id,
      }).expect(204);
      expect(await queuedFor()).toEqual([organization._id, organization._id]);
    });

    it('refuses to kick a co-admin named by an uppercase id', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { user: coAdmin } = await person();
      const organization = await createOrganization(
        api,
        { adminIds: [owner._id, coAdmin._id] },
        [coAdmin._id],
      );
      await post(organizationUrl(organization.slug, '/kick'), ownerSession, {
        userId: coAdmin._id.toUpperCase(),
      })
        .expect(409)
        .expect(issueCode('admin_not_kickable'));
      expect(await membershipsOf(coAdmin._id)).toEqual([organization._id]);
    });

    it('lets an administrator leave while another remains, giving up the rights in the history', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { user: helper, session: helperSession } = await person();
      const organization = await createOrganization(api, {
        adminIds: [owner._id, helper._id],
      });
      await post(
        organizationUrl(organization.slug, '/leave'),
        helperSession,
      ).expect(204);
      expect(await membershipsOf(helper._id)).toEqual([]);
      const stored = await api.organizations
        .findById(organization._id)
        .lean()
        .exec();
      expect(stored?.adminIds.map(uuidStr)).toEqual([owner._id]);
      const history = dataOf<OrganizationRevisionResponse[]>(
        await get(
          organizationUrl(organization.slug, '/revisions'),
          ownerSession,
        ).expect(200),
      );
      expect(history[0]).toMatchObject({
        action: 'edit',
        editor: { username: helper.username },
        changes: {
          admins: {
            before: [owner.username, helper.username].sort(),
            after: [owner.username],
          },
        },
      });
      await post(organizationUrl(organization.slug, '/leave'), ownerSession)
        .expect(409)
        .expect(issueCode('last_admin'));
    });

    it('lets only one of the last two administrators leave when both try at once', async () => {
      const { user: first, session: firstSession } = await person();
      const { user: second, session: secondSession } = await person();
      const organization = await createOrganization(api, {
        adminIds: [first._id, second._id],
      });
      const url = organizationUrl(organization.slug, '/leave');
      const statuses = (
        await Promise.all([post(url, firstSession), post(url, secondSession)])
      ).map((response) => response.status);
      expect(statuses.sort()).toEqual([204, 409]);
      const stored = await api.organizations
        .findById(organization._id)
        .lean()
        .exec();
      expect(stored?.adminIds).toHaveLength(1);
    });

    it('records edits, with admins by username, and kicks in a history only administrators read', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { user: helper } = await person();
      const { user: member } = await person();
      const { session: outsider } = await person();
      const organization = await createOrganization(
        api,
        { adminIds: [owner._id] },
        [member._id, helper._id],
      );
      const url = organizationUrl(organization.slug);
      await patch(url, ownerSession, {
        name: 'Renamed',
        adminIds: [owner._id, helper._id],
      }).expect(200);
      await patch(url, ownerSession, { name: 'Renamed' }).expect(200);
      await post(organizationUrl(organization.slug, '/kick'), ownerSession, {
        userId: member._id,
      }).expect(204);
      await get(`${url}/revisions`, outsider).expect(403);
      const history = dataOf<OrganizationRevisionResponse[]>(
        await get(`${url}/revisions`, ownerSession).expect(200),
      );
      expect(history.map((row) => row.action)).toEqual(['kick', 'edit']);
      expect(history[0]).toMatchObject({
        editor: { username: owner.username },
        changes: { member: { before: member.username, after: null } },
      });
      expect(history[1].changes).toEqual({
        name: { before: organization.name, after: 'Renamed' },
        admins: {
          before: [owner.username],
          after: [owner.username, helper.username].sort(),
        },
      });
    });

    it('lets only edit_all_organization queue a points recalculation', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { session: staff } = await person({
        permissions: ['judge.edit_all_organization'],
      });
      const organization = await createOrganization(api, {
        adminIds: [owner._id],
      });
      const url = organizationUrl(organization.slug, '/recalculate');
      await post(url, ownerSession).expect(403);
      await post(organizationUrl('missing', '/recalculate'), staff).expect(404);
      await post(url, staff).expect(204);
      expect(await queuedFor()).toEqual([organization._id]);
    });

    it('previews about text, escaped like a save, only for creators and administrators', async () => {
      const { user: owner, session: ownerSession } = await person();
      const { session: outsider } = await person();
      await createOrganization(api, { adminIds: [owner._id] });
      const url = '/api/internal/organizations/render-preview';
      await post(url, outsider, { markdown: 'hi' }).expect(403);
      const { html } = dataOf<{ html: string }>(
        await post(url, ownerSession, { markdown: '<b>hi</b>' }).expect(200),
      );
      expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    });

    it('limits about changes per user, refusing before any render; a refused body costs a hit', async () => {
      const { user: owner, session } = await person();
      const { slug } = await createOrganization(api, { adminIds: [owner._id] });
      const render = jest
        .spyOn(markup, 'renderField')
        .mockImplementationOnce(() => {
          throw new AppError('validation_failed', 400, 'Too much math');
        });
      await patch(organizationUrl(slug), session, { about: 'refused' }).expect(
        400,
      );
      for (let index = 0; index < ORGANIZATION_ABOUT_LIMIT - 1; index += 1)
        await patch(organizationUrl(slug), session, {
          about: `about ${index}`,
        }).expect(200);
      render.mockClear();
      await patch(organizationUrl(slug), session, { about: 'one too many' })
        .expect(429)
        .expect(errorCode('rate_limited'));
      expect(render).not.toHaveBeenCalled();
      render.mockRestore();
    });

    it('searches members by username and ranks only the matches', async () => {
      const { user: best } = await person({ performancePoints: 30 });
      const { user: middle } = await person({ performancePoints: 20 });
      const { user: worst } = await person({ performancePoints: 10 });
      await api.users.updateMany({ _id: { $in: [best._id, worst._id] } }, [
        { $set: { username: { $concat: ['findme_', '$username'] } } },
      ]);
      const organization = await createOrganization(api, {}, [
        best._id,
        middle._id,
        worst._id,
      ]);
      const rows = dataOf<{ id: string; rank: number }[]>(
        await api
          .http()
          .get(organizationUrl(organization.slug, '/members?search=FINDME'))
          .expect(200),
      );
      expect(rows.map(({ id, rank }) => [id, rank])).toEqual([
        [best._id, 1],
        [worst._id, 2],
      ]);
    });

    it('gives exactly one of eight parallel creates the last admin role', async () => {
      const { user, session } = await person({
        permissions: ['judge.add_organization'],
      });
      for (let index = 0; index < 2; index++)
        await createOrganization(api, { adminIds: [user._id] });
      const statuses = (
        await Promise.all(
          Array.from({ length: 8 }, (_unused, index) => `parallel${index}`).map(
            (slug) =>
              post('/api/internal/organizations', session, {
                name: slug,
                slug,
              }),
          ),
        )
      ).map((response) => response.status);
      expect(statuses.filter((status) => status === 201)).toHaveLength(1);
      expect(
        statuses.filter((status) => status === 409 || status === 403),
      ).toHaveLength(7);
      expect(
        await api.organizations.countDocuments({ adminIds: user._id }),
      ).toBe(3);
    });
  });

  describe('organization submissions', () => {
    beforeAll(() => api.reset());
    let catalog: Catalog;
    let world: OrganizationWorld;
    let viewAll: TestSession;
    /** Submission id -> a label, so a failure names the rows. */
    const labels = new Map<string, string>();
    const listAs = async (session: TestSession, query = '') =>
      dataOf<Array<{ id: string }>>(
        await authed(
          api
            .http()
            .get(
              organizationUrl(world.organization.slug, `/submissions${query}`),
            ),
          session,
        ).expect(200),
      )
        .map(({ id }) => labels.get(id))
        .sort();
    const submit = async (
      label: string,
      userId: string,
      problemId: string,
      contest?: string,
    ) => {
      const submission = await seedSubmission(api, {
        user: userId,
        problem: problemId,
        language: catalog.languages.cpp,
        ...(contest ? { contest } : {}),
      });
      labels.set(uuidStr(submission._id), label);
    };

    beforeAll(async () => {
      catalog = await seedCatalog(api);
      world = await seedOrganizationWorld(api);
      const other = await createOrganization(api);
      const viewer = await createUserWith(api, 'subviewall', {
        permissions: ['judge.view_all_submission'],
      });
      viewAll = await loginAs(api, viewer._id);
      const organizationId = world.organization._id;
      const [open, hidden, own, foreign, inContest] = await Promise.all([
        createProblem(api, catalog, { code: 'osub_open' }),
        createProblem(api, catalog, { code: 'osub_hidden', isPublic: false }),
        createProblem(api, catalog, {
          code: 'osub_own',
          isOrganizationPrivate: true,
          organizations: [organizationId],
        }),
        createProblem(api, catalog, {
          code: 'osub_foreign',
          isOrganizationPrivate: true,
          organizations: [other._id],
        }),
        createProblem(api, catalog, { code: 'osub_contest' }),
      ]);
      const contest = await createContest(api, {
        problems: [contestProblem(inContest._id, 1)],
      });
      const member = world.member.user._id;
      await submit('member-open', member, open._id);
      await submit('member-hidden', member, hidden._id);
      await submit('member-own', member, own._id);
      await submit('member-foreign', member, foreign._id);
      await submit(
        'member-running-contest',
        member,
        inContest._id,
        contest._id,
      );
      await submit('admin-open', world.admin.user._id, open._id);
      await submit('outsider-open', world.outsider.user._id, open._id);
      const hiddenMember = await createUserWith(api, 'subunlisted', {
        isUnlisted: true,
        organizations: [organizationId],
      });
      await submit('unlisted-open', hiddenMember._id, open._id);
    });

    it('lists only listed members, on problems the viewer may see, never a running contest of another user', async () => {
      expect(await listAs(world.admin.session)).toEqual([
        'admin-open',
        'member-open',
        'member-own',
      ]);
    });

    it("keeps the viewer's own running-contest submission and hides problems the organization cannot reveal", async () => {
      expect(await listAs(world.member.session)).toEqual([
        'admin-open',
        'member-open',
        'member-own',
        'member-running-contest',
      ]);
    });

    it('lets view_all_submission in without membership, still under problem visibility', async () => {
      expect(await listAs(viewAll)).toEqual([
        'admin-open',
        'member-open',
        'member-running-contest',
      ]);
    });

    it('lets edit_all_organization in without membership', async () => {
      const staff = await createUserWith(api, 'suborgstaff', {
        permissions: ['judge.edit_all_organization'],
      });
      expect(await listAs(await loginAs(api, staff._id))).toEqual([
        'admin-open',
        'member-open',
      ]);
    });

    it('refuses outsiders and anonymous viewers', async () => {
      const url = organizationUrl(world.organization.slug, '/submissions');
      await authed(api.http().get(url), world.outsider.session).expect(403);
      await api.http().get(url).expect(401);
    });

    it('keeps the staff-only status filter for staff', async () => {
      await authed(
        api
          .http()
          .get(
            organizationUrl(world.organization.slug, '/submissions?status=QU'),
          ),
        world.admin.session,
      ).expect(400);
    });
  });
}

{
  describe('organization delete', () => {
    let catalog: Catalog;
    const users: Record<string, { _id: string }> = {};
    const sessions: Record<string, TestSession> = {};
    const remove = (slug: string, session: TestSession) =>
      authed(api.http().delete(organizationUrl(slug)), session);
    const get = (url: string, session: TestSession) =>
      authed(api.http().get(url), session);

    beforeAll(async () => {
      await api.reset();
      catalog = await seedCatalog(api);
      const roles: Array<[string, Partial<User>]> = [
        ['root', { isSuperuser: true }],
        ['staff', { permissions: ['judge.edit_all_organization'] }],
        ['member', {}],
        ['admin', {}],
      ];
      for (const [name, extra] of roles) {
        users[name] = await createUserWith(api, `del_${name}`, extra);
        sessions[name] = await loginAs(api, users[name]._id);
      }
    });

    it('is refused to staff who may edit every organization but are not superusers', async () => {
      await createOrganization(api, { slug: 'kept' });
      await remove('kept', sessions.staff)
        .expect(403)
        .expect(errorCode('forbidden'));
      await get(organizationUrl('kept'), sessions.staff).expect(200);
    });

    it('hides the organization, keeps its content unlinked and private, and releases its members', async () => {
      const organization = await createOrganization(
        api,
        { slug: 'doomed', adminIds: [users.admin._id] },
        [users.member._id],
      );
      const id = uuidStr(organization._id);
      await createProblem(api, catalog, {
        code: 'orgonly',
        isOrganizationPrivate: true,
        organizations: [id],
      });
      const contest = await api.contests.create({
        key: 'orgcontest',
        name: 'Org contest',
        startTime: new Date(Date.now() - 3_600_000),
        endTime: new Date(Date.now() + 3_600_000),
        isVisible: true,
        isOrganizationPrivate: true,
        organizations: [id],
      });
      const post = await api.blogPosts.create({
        title: 'Members only',
        slug: 'doomed',
        organization: id,
        publishOn: new Date(Date.now() - 60_000),
        visible: true,
        content: 'Hello',
        contentHtml: '<p>Hello</p>',
      });
      const outsider = await createUserWith(api, 'del_requester');
      await api.organizationRequests.create({
        organization: id,
        user: outsider._id,
        reason: 'Let me in',
      });
      await get('/api/internal/problems/orgonly', sessions.member).expect(200);

      await remove('doomed', sessions.root).expect(204);

      await get(organizationUrl('doomed'), sessions.root).expect(404);
      await remove('doomed', sessions.root).expect(204);
      await remove('never-was', sessions.root).expect(404);
      const listed = dataOf<OrganizationListItemResponse[]>(
        await get('/api/internal/organizations', sessions.root).expect(200),
      ).map((item) => item.slug);
      expect(listed).not.toContain('doomed');
      expect(await api.organizations.countDocuments({ _id: id })).toBe(1);

      const problem = await api.problems.findOne({ code: 'orgonly' }).lean();
      expect(problem).toMatchObject({
        isOrganizationPrivate: true,
        organizations: [],
      });
      await get('/api/internal/problems/orgonly', sessions.member).expect(404);
      expect(await api.contests.findById(contest._id).lean()).toMatchObject({
        isOrganizationPrivate: true,
        organizations: [],
      });
      expect(await api.blogPosts.findById(post._id).lean()).toMatchObject({
        organization: null,
        visible: false,
      });
      await api
        .http()
        .get(postUrl(uuidStr(post._id)))
        .expect(404);

      for (const userId of [users.member._id, users.admin._id])
        expect(
          (await api.users.findById(userId).lean())!.organizations.map(uuidStr),
        ).not.toContain(id);
      const request = await api.organizationRequests
        .findOne({ organization: id })
        .lean();
      expect(request!.state).toBe('R');
      expect(uuidStr(request!.decidedBy!)).toBe(uuidStr(users.root._id));
    });
  });
}
