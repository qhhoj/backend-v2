import { status } from '@grpc/grpc-js';
import { Logger } from '@nestjs/common';
import { mongo } from 'mongoose';
import type { Connection } from 'mongoose';
import { Writable } from 'node:stream';
import type { UploadChunk } from '@libs/judge-proto';
import type { GenerationsRepository } from '../generations/generations.repository';
import { GenerationTransfer, heldGeneration } from './generation-transfer';
import type { UploadCall } from './generation-transfer';

describe('heldGeneration', () => {
  const holder = { id: 'session-1', generations: new Set(['gen-1']) };

  it.each([
    {
      name: 'the live session holding it',
      generationId: 'gen-1',
      sessionId: 'session-1',
      expected: true,
    },
    {
      name: 'another generation',
      generationId: 'gen-2',
      sessionId: 'session-1',
      expected: false,
    },
    {
      name: 'another session id',
      generationId: 'gen-1',
      sessionId: 'session-0',
      expected: false,
    },
    {
      name: 'an empty session id',
      generationId: 'gen-1',
      sessionId: '',
      expected: false,
    },
  ])('$name: $expected', ({ generationId, sessionId, expected }) => {
    expect(heldGeneration(holder, generationId, sessionId)).toBe(expected);
  });

  it('refuses a judge with no live session', () => {
    expect(heldGeneration(undefined, 'gen-1', 'session-1')).toBe(false);
  });
});

describe('GenerationTransfer', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers INTERNAL when storing a chunk fails while the judge prepares the next one', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const file = Object.assign(
      new Writable({
        write: (_chunk, _encoding, stored) =>
          setImmediate(stored, new Error('mongo down')),
      }),
      { abort: () => Promise.resolve() },
    );
    jest
      .spyOn(mongo.GridFSBucket.prototype, 'openUploadStream')
      .mockReturnValue(file as unknown as mongo.GridFSBucketWriteStream);
    const transfer = new GenerationTransfer(
      {
        runningOf: () => Promise.resolve({ maxUploadBytes: 100 }),
      } as unknown as GenerationsRepository,
      { db: { collection: () => ({}) } } as unknown as Connection,
    );
    const chunk = {
      generationId: 'gen-1',
      sessionId: 'session-1',
      data: Buffer.from('zip'),
    } as UploadChunk;
    async function* chunks() {
      yield chunk;
      await new Promise((resolve) => file.once('close', resolve));
      yield chunk;
    }
    const reply = jest.fn();
    await transfer.receiveUpload(
      chunks() as unknown as UploadCall,
      { id: 'session-1', generations: new Set(['gen-1']) },
      reply,
    );
    expect(reply.mock.calls).toEqual([
      [expect.objectContaining({ code: status.INTERNAL })],
    ]);
  });
});
