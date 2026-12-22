import { Contest, ContestTag, newId } from '@libs/database';
import { setupMigrationsTest } from '../../../test/migrations-setup';
import type { MigrationsTest } from '../../../test/migrations-setup';
import { ContestTagCatalogueMigration } from './contest-tag-catalogue.migration';

describe('contest tag catalogue migration', () => {
  let test: MigrationsTest;

  beforeAll(async () => {
    test = await setupMigrationsTest();
  });
  afterAll(() => test.teardown());

  it('adds a row for each carried tag that has none, keeps the others, and changes nothing the second time', async () => {
    const contests = test.model<Contest>(Contest.name);
    const tags = test.model<ContestTag>(ContestTag.name);
    await contests.collection.insertMany(
      [['olp', 'official'], ['official'], []].map((carried, index) => ({
        _id: newId() as never,
        key: `c${index}`,
        tags: carried,
      })),
    );
    await tags.create({ slug: 'olp', name: 'Olympiad', color: 'tag-3' });
    const migration = test.module.get(ContestTagCatalogueMigration);

    expect(await migration.run()).toBe(1);
    const rows = await test.hydrated(ContestTag.name);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: 'olp',
          name: 'Olympiad',
          color: 'tag-3',
        }),
        expect.objectContaining({
          slug: 'official',
          name: 'official',
          color: 'tag-1',
          description: '',
          order: 0,
        }),
      ]),
    );
    // The api reads ids as UUIDs, so an inserted row needs one like any other.
    for (const { _id } of await test.stored(ContestTag.name))
      expect((_id as { sub_type?: number }).sub_type).toBe(4);

    expect(await migration.run()).toBe(0);
    expect(await test.hydrated(ContestTag.name)).toEqual(rows);
  });
});
