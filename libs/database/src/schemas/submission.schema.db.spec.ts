import mongoose from 'mongoose';
import { startMongo } from '../testing';
import type { TestMongo } from '../testing';
import { newId } from '../uuid';
import {
  MAX_CASE_FEEDBACK_LENGTH,
  MAX_CASE_TEXT_LENGTH,
  MAX_SOURCE_LENGTH,
  SubmissionSchema,
} from './submission.schema';
import { SubmissionSourceSchema } from './submission-source.schema';

describe('Submission schemas', () => {
  let replSet: TestMongo;
  const Submissions = mongoose.model('SubmissionSchemaSpec', SubmissionSchema);
  const Sources = mongoose.model(
    'SubmissionSourceSchemaSpec',
    SubmissionSourceSchema,
  );
  const references = () => ({
    user: newId(),
    problem: newId(),
    language: newId(),
  });
  const cjk = (characters: number) => '漢'.repeat(characters);
  const acceptedCase = {
    position: 1,
    status: 'AC',
    time: 0.1,
    memory: 1024,
    points: 1,
    total: 1,
  };
  beforeAll(async () => {
    replSet = await startMongo();
    await mongoose.connect(replSet.getUri());
    await Promise.all([Submissions.syncIndexes(), Sources.syncIndexes()]);
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });
  it.each([
    [{ status: 'XX' }],
    [{ result: 'XX' }],
    [{ priority: 5 }],
    [{ cases: [{ ...acceptedCase, status: 'RJ' }] }],
    [
      {
        cases: [
          {
            ...acceptedCase,
            feedback: 'x'.repeat(MAX_CASE_FEEDBACK_LENGTH + 1),
          },
        ],
      },
    ],
    // 3 bytes per character: under the character limit, over the byte limit
    [
      {
        cases: [
          { ...acceptedCase, feedback: cjk(MAX_CASE_FEEDBACK_LENGTH / 2) },
        ],
      },
    ],
    [
      {
        cases: [
          { ...acceptedCase, extendedFeedback: cjk(MAX_CASE_TEXT_LENGTH / 2) },
        ],
      },
    ],
    [{ cases: [{ ...acceptedCase, output: cjk(MAX_CASE_TEXT_LENGTH / 2) }] }],
  ])('rejects %j', async (fields) => {
    await expect(
      Submissions.create({ ...references(), ...fields }),
    ).rejects.toThrow(/validation failed/);
  });
  it('leaves cases out of queries unless selected', async () => {
    const { _id } = await Submissions.create({
      ...references(),
      cases: [acceptedCase],
    });
    expect((await Submissions.findById(_id).lean())?.cases).toBeUndefined();
    expect(
      (await Submissions.findById(_id).select('+cases').lean())?.cases,
    ).toEqual([
      expect.objectContaining({ position: 1, status: 'AC', batch: null }),
    ]);
  });
  it('counts the list around hidden contests without reading a submission', async () => {
    const [viewer, other, hidden] = [newId(), newId(), newId()];
    const problems = Array.from({ length: 5 }, () => newId());
    await Submissions.insertMany(
      Array.from({ length: 1050 }, (unused, row) => ({
        ...references(),
        problem: problems[row % 5],
        user: row % 7 === 0 ? viewer : other,
        contest: row % 3 === 0 ? hidden : null,
      })),
    );
    const outsideHidden = { contest: { $nin: [hidden] } };
    // The pipeline `countDocuments` sends.
    const read = async (clause: object) => {
      const filter = { $and: [{ problem: { $in: problems } }, clause] };
      const plan: unknown = await Submissions.aggregate([
        { $match: Submissions.find().cast(Submissions, filter) as object },
        { $group: { _id: 1, n: { $sum: 1 } } },
      ]).explain('executionStats');
      const [, documents] =
        /"totalDocsExamined":(\d+)/.exec(JSON.stringify(plan)) ?? [];
      return [await Submissions.countDocuments(filter), Number(documents)];
    };
    expect(await read(outsideHidden)).toEqual([700, 0]);
    expect(await read({ $or: [outsideHidden, { user: viewer }] })).toEqual([
      750, 0,
    ]);
  });
  it('keys a source by its submission id and caps it at 65536 characters', async () => {
    const id = newId();
    await Sources.create({ _id: id, source: 'x'.repeat(MAX_SOURCE_LENGTH) });
    expect((await Sources.findById(id))?.source).toHaveLength(
      MAX_SOURCE_LENGTH,
    );
    await expect(Sources.create({ _id: id, source: 'again' })).rejects.toThrow(
      /duplicate key/,
    );
    await expect(
      Sources.create({
        _id: newId(),
        source: 'x'.repeat(MAX_SOURCE_LENGTH + 1),
      }),
    ).rejects.toThrow(/validation failed/);
  });
});
