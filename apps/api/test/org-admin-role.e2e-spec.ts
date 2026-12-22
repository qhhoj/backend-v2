import { GroupsQuerier } from '@libs/auth';
import { uuidStr } from '@libs/database';
import type { User } from '@libs/database';
import { createOrganization, organizationUrl } from './organization-fixtures';
import { authed, createUserWith, loginAs } from './problem-fixtures';
import type { TestSession } from './problem-fixtures';
import { setTimeout as sleep } from 'node:timers/promises';
import { OrganizationMembersRepository } from '../src/modules/organizations/core/organization-members.repository';
import { setupApiTest } from './setup';
import type { ApiTest } from './setup';

/**
 * Admin changes: a new admin must already be a member (unless staff), and the
 * admin role follows organization creation and demotion.
 */
describe('Organization admin changes', () => {
  let api: ApiTest;
  let roleId: string;
  const sessions: Record<string, TestSession> = {};
  const users: Record<string, { _id: string }> = {};

  beforeAll(async () => {
    api = await setupApiTest();
    const roles: Array<[string, Partial<User>]> = [
      ['owner', { permissions: ['judge.add_organization'] }],
      ['member', {}],
      ['outsider', {}],
      ['staff', { permissions: ['judge.edit_all_organization'] }],
      ['root', { isSuperuser: true }],
    ];
    for (const [name, extra] of roles) {
      users[name] = await createUserWith(api, name, extra);
      sessions[name] = await loginAs(api, users[name]._id);
    }
    const role = await api.groups.create({
      name: 'Org Admin',
      permissions: ['judge.edit_own_problem'],
    });
    roleId = uuidStr(role._id);
    await api.app.get(GroupsQuerier).resync();
  });

  afterAll(() => api.teardown());

  const hasRole = async (who: string) =>
    (await api.users.findById(users[who]._id).lean())!.groups
      .map(uuidStr)
      .includes(roleId);
  const setAdmins = (slug: string, as: string, names: string[]) =>
    authed(api.http().patch(organizationUrl(slug)), sessions[as]).send({
      adminIds: names.map((name) => users[name]._id),
    });

  it('refuses a non-member as new admin, accepts a member, gives no role on update, takes it back on demotion', async () => {
    const created = await authed(
      api.http().post('/api/internal/organizations'),
      sessions.owner,
    )
      .send({ name: 'Role Org', slug: 'role-org' })
      .expect(201);
    const slug = (created.body as { data: { slug: string } }).data.slug;
    expect(await hasRole('owner')).toBe(true);

    const refused = await setAdmins(slug, 'owner', [
      'owner',
      'outsider',
    ]).expect(422);
    expect(JSON.stringify(refused.body)).toContain('not_a_member');
    expect(await hasRole('outsider')).toBe(false);

    await api.users.updateOne(
      { _id: users.member._id },
      {
        $push: {
          organizations: (await api.organizations.findOne({ slug }))!._id,
        },
      },
    );
    await setAdmins(slug, 'owner', ['owner', 'member']).expect(200);
    expect(await hasRole('member')).toBe(false);

    await setAdmins(slug, 'member', ['member']).expect(200);
    expect(await hasRole('owner')).toBe(false);
  });

  it('keeps the role of a demoted admin who administers another organization', async () => {
    const other = await createOrganization(api, {
      adminIds: [users.member._id],
    });
    const first = await createOrganization(api, {
      adminIds: [users.member._id, users.owner._id],
    });
    await api.users.updateOne(
      { _id: users.member._id },
      { $addToSet: { groups: roleId } },
    );
    await setAdmins(first.slug, 'owner', ['owner']).expect(200);
    expect(await hasRole('member')).toBe(true);
    expect(other.adminIds.map(uuidStr)).toContain(users.member._id);
  });

  it('lets staff add a non-member as admin', async () => {
    const organization = await createOrganization(api, {
      adminIds: [users.owner._id],
    });
    await setAdmins(organization.slug, 'staff', ['owner', 'outsider']).expect(
      200,
    );
    const stored = (await api.organizations.findById(organization._id).lean())!;
    expect(stored.adminIds.map(uuidStr)).toContain(users.outsider._id);
  });

  describe('an admin who stops being one without a demotion', () => {
    const leave = (slug: string, who: string) =>
      authed(api.http().post(organizationUrl(slug, '/leave')), sessions[who]);
    const remove = (slug: string) =>
      authed(api.http().delete(organizationUrl(slug)), sessions.root);
    const organizationOf = (...names: string[]) =>
      createOrganization(
        api,
        { adminIds: names.map((name) => users[name]._id) },
        names.map((name) => users[name]._id),
      );
    const freshAdmins = async (...names: string[]) => {
      for (const name of names) {
        users[name] = await createUserWith(api, name, { groups: [roleId] });
        sessions[name] = await loginAs(api, users[name]._id);
      }
    };

    it('loses the role by leaving the last organization they administer', async () => {
      await freshAdmins('leaver', 'stayer');
      const first = await organizationOf('leaver', 'stayer');
      const second = await organizationOf('leaver', 'stayer');
      await leave(first.slug, 'leaver').expect(204);
      expect(await hasRole('leaver')).toBe(true);
      await leave(second.slug, 'leaver').expect(204);
      expect(await hasRole('leaver')).toBe(false);
      expect(await hasRole('stayer')).toBe(true);
    });

    it('loses the role when the last organization they administer is deleted', async () => {
      await freshAdmins('closer', 'keeper');
      const doomed = await organizationOf('closer', 'keeper');
      await organizationOf('keeper');
      await remove(doomed.slug).expect(204);
      expect(await hasRole('closer')).toBe(false);
      expect(await hasRole('keeper')).toBe(true);
    });
  });

  describe('a member who is made an admin while their membership is being removed', () => {
    const paths: Array<
      [string, (slug: string, name: string) => ReturnType<typeof setAdmins>]
    > = [
      [
        'leaving',
        (slug, name) =>
          authed(
            api.http().post(organizationUrl(slug, '/leave')),
            sessions[name],
          ),
      ],
      [
        'being kicked',
        (slug, name) =>
          authed(
            api.http().post(organizationUrl(slug, '/kick')),
            sessions.owner,
          ).send({ userId: users[name]._id }),
      ],
      [
        'their own profile edit',
        (_slug, name) =>
          authed(
            api.http().patch('/api/internal/profile'),
            sessions[name],
          ).send({ organizations: [] }),
      ],
      [
        'a staff edit of their profile',
        (_slug, name) =>
          authed(
            api.http().patch(`/api/internal/admin/users/${name}/profile`),
            sessions.root,
          ).send({ organizations: [] }),
      ],
    ];

    it.each(paths)(
      'never ends as an admin who is no member: %s',
      async (label, act) => {
        const name = `racer${paths.findIndex(([path]) => path === label)}`;
        users[name] = await createUserWith(api, name);
        sessions[name] = await loginAs(api, users[name]._id);
        const { _id, slug } = await createOrganization(
          api,
          { adminIds: [users.owner._id] },
          [users[name]._id],
        );
        const members = api.app.get(OrganizationMembersRepository);
        let promotion: Promise<unknown> | undefined;
        // The promotion arrives between the check and the write of the removal.
        const interrupted = async <Result>(write: () => Promise<Result>) => {
          promotion ??= Promise.resolve(
            setAdmins(slug, 'owner', ['owner', name]),
          );
          await sleep(400);
          return write();
        };
        const remove = members.remove.bind(members);
        const reorder = members.reorderIfUnchanged.bind(members);
        const spies = [
          jest
            .spyOn(members, 'remove')
            .mockImplementation((...args) =>
              interrupted(() => remove(...args)),
            ),
          jest
            .spyOn(members, 'reorderIfUnchanged')
            .mockImplementation((...args) =>
              interrupted(() => reorder(...args)),
            ),
        ];
        try {
          await act(slug, name);
          await promotion;
        } finally {
          spies.forEach((spy) => spy.mockRestore());
        }
        const stored = (await api.organizations.findById(_id).lean())!;
        expect(stored.adminIds.map(uuidStr)).toEqual([users.owner._id]);
        expect(await members.isMember(users[name]._id, _id)).toBe(false);
      },
    );
  });
});
