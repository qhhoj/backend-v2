import mongoose from 'mongoose';
import { startMongo } from '../testing';
import type { TestMongo } from '../testing';
import { newId, toUuid } from '../uuid';
import { OrganizationProblemSchema } from './organization-problem.schema';

describe('OrganizationProblem schema', () => {
  let replSet: TestMongo;
  const Links = mongoose.model(
    'OrganizationProblemSchemaSpec',
    OrganizationProblemSchema,
  );
  beforeAll(async () => {
    replSet = await startMongo();
    await mongoose.connect(replSet.getUri());
    await Links.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  it('finds where a problem is archived without scanning every link', async () => {
    const plan = await Links.collection
      .find({ problem: toUuid(newId()), archived: true })
      .explain('queryPlanner');
    expect(JSON.stringify(plan)).toContain('"IXSCAN"');
  });
});
