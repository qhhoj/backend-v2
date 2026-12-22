import { Organization, User } from '@libs/database';
import { setupMigrationsTest } from '../../../test/migrations-setup';
import type { MigrationsTest } from '../../../test/migrations-setup';
import { OrganizationMemberCountsMigration } from './organization-member-counts.migration';

describe('organization member counts migration', () => {
  let test: MigrationsTest;

  beforeAll(async () => {
    test = await setupMigrationsTest();
  });
  afterAll(() => test.teardown());

  it('stores the members without the signups that nobody activated, and changes nothing the second time', async () => {
    const organizations = test.model<Organization>(Organization.name);
    const users = test.model<User>(User.name);
    const [wrong, right, empty] = await organizations.create(
      [3, 1, 2].map((memberCount, index) => ({
        name: `School ${index}`,
        slug: `school${index}`,
        shortName: `S${index}`,
        about: '',
        aboutHtml: '',
        memberCount,
      })),
    );
    const member = (
      username: string,
      organizationIds: string[],
      extra: Partial<User> = {},
    ) => ({
      username,
      password: '!',
      isActive: true,
      organizations: organizationIds,
      ...extra,
    });
    await users.create([
      member('active', [wrong._id, right._id]),
      member('left', [wrong._id], { isActive: false, lastLogin: new Date() }),
      member('pending', [wrong._id, empty._id], { isActive: false }),
      member('outside', []),
    ]);
    const counts = async () =>
      Object.fromEntries(
        (await organizations.find().lean()).map(({ slug, memberCount }) => [
          slug,
          memberCount,
        ]),
      );
    const migration = test.module.get(OrganizationMemberCountsMigration);

    expect(await migration.run()).toBe(2);
    expect(await counts()).toEqual({ school0: 2, school1: 1, school2: 0 });
    const rows = await test.stored(Organization.name);

    expect(await migration.run()).toBe(0);
    expect(await test.stored(Organization.name)).toEqual(rows);
  });
});
