import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { AppError, REDIS } from '@libs/common';
import { communityJobs, TICKET_EVENTS_CHANNEL } from '@libs/community';
import type { DiscordWebhookJob, TicketEvent } from '@libs/community';
import { newId, toUuid, uuidStr } from '@libs/database';
import type {
  TicketDetailResponse,
  TicketMessageResponse,
} from '../src/modules/tickets/core/dto/ticket.response';
import {
  clearRateLimits,
  contestProblem,
  createContest,
  joinParticipation,
  makeCurrent,
} from './contest-fixtures';
import { authed, createProblem, seedCatalog } from './problem-fixtures';
import type { Catalog, TestSession } from './problem-fixtures';
import { dataOf } from './submission-fixtures';
import { errorCode, setupApiTest } from './setup';
import type { ApiTest } from './setup';
import { createTicket, signedIn, ticketUrl } from './ticket-fixtures';
import * as markup from '../src/modules/problems/editing/problem-markup';
import { TICKET_MESSAGE_LIMIT } from '../src/modules/tickets/core/rate-limits';

describe('filing tickets and posting messages', () => {
  let api: ApiTest;
  let catalog: Catalog;
  let queue: Queue<DiscordWebhookJob>;
  let subscriber: Redis;
  const events: TicketEvent[] = [];
  const people: Record<string, { id: string; session: TestSession }> = {};
  const post = (who: string, path: string, body: Record<string, unknown>) =>
    authed(api.http().post(path), people[who].session).send(body);
  const fileFor = (
    who: string,
    code: string,
    body: Record<string, unknown> = {
      title: 'Wrong answer',
      body: 'Sample 2 looks wrong',
    },
  ) => post(who, `/api/internal/problems/${code}/tickets`, body);

  beforeAll(async () => {
    api = await setupApiTest();
    catalog = await seedCatalog(api);
    await api.setSetting('discord.webhooks', {
      default: 'http://127.0.0.1:9/secret-hook',
    });
    queue = api.app.get(getQueueToken(communityJobs.discordWebhook.queue));
    subscriber = api.app.get<Redis>(REDIS).duplicate();
    await subscriber.subscribe(TICKET_EVENTS_CHANNEL);
    // The channel is server-wide: keep only events of this file's tickets
    // (another jest worker publishes too), in order.
    let received = Promise.resolve();
    subscriber.on('message', (_channel, raw) => {
      const event = JSON.parse(raw) as TicketEvent;
      received = received.then(async () => {
        if (await api.tickets.exists({ _id: event.ticketId }))
          events.push(event);
      });
    });
    for (const [name, extra] of [
      ['filer', {}],
      ['author', {}],
      ['contestAuthor', {}],
      ['muted', { mute: true }],
      ['outsider', {}],
      ['assignee', {}],
    ] as const) {
      const { user, session } = await signedIn(api, name, extra);
      people[name] = { id: user._id, session };
    }
    await createProblem(api, catalog, {
      code: 'sum_two',
      authors: [people.author.id],
    });
    await createProblem(api, catalog, {
      code: 'secret_one',
      isPublic: false,
      authors: [people.author.id],
    });
  });
  beforeEach(async () => {
    await queue.drain();
    await clearRateLimits(api);
    events.length = 0;
  });
  afterAll(async () => {
    await subscriber.quit();
    await queue.obliterate({ force: true });
    await api.teardown();
  });

  it('files on a private problem only while its contest is current, and not before it starts', async () => {
    const secret = (await api.problems.findOne({ code: 'secret_one' }))!;
    const contest = await createContest(api, {
      authors: [people.contestAuthor.id],
      problems: [contestProblem(secret._id, 1)],
    });
    const participation = await joinParticipation(
      api,
      contest._id,
      people.filer.id,
    );
    await makeCurrent(api, people.filer.id, participation._id);
    const inside = dataOf<TicketDetailResponse>(
      await fileFor('filer', 'secret_one').expect(201),
    );
    expect(inside.assignees.map((assignee) => assignee.username)).toEqual([
      'contestAuthor',
    ]);
    await makeCurrent(api, people.filer.id, null);
    await fileFor('filer', 'secret_one').expect(404);
    const upcoming = await createContest(api, {
      startTime: new Date(Date.now() + 3_600_000),
      endTime: new Date(Date.now() + 7_200_000),
      problems: [contestProblem(secret._id, 1)],
    });
    await makeCurrent(
      api,
      people.filer.id,
      (await joinParticipation(api, upcoming._id, people.filer.id))._id,
    );
    await fileFor('filer', 'secret_one').expect(404);
    await makeCurrent(api, people.filer.id, null);
  });

  it('refuses unknown or invisible problems, muted users and signed-out visitors', async () => {
    await fileFor('outsider', 'secret_one').expect(404);
    await fileFor('outsider', 'nope').expect(404);
    await fileFor('author', 'secret_one').expect(201);
    await fileFor('muted', 'sum_two')
      .expect(403)
      .expect(errorCode('forbidden'));
    await api
      .http()
      .post('/api/internal/problems/sum_two/tickets')
      .send({ title: 'x', body: 'y' })
      .expect(401);
    await fileFor('filer', 'sum_two', { title: '   ', body: 'y' }).expect(400);
    await fileFor('filer', 'sum_two', { title: 'x', body: '' }).expect(400);
    await fileFor('filer', 'sum_two', { title: 'x'.repeat(101), body: 'y' })
      .expect(400)
      .expect(errorCode('validation_failed'));
    await fileFor('filer', 'sum_two', { title: 'x', body: 'y'.repeat(8193) })
      .expect(400)
      .expect(errorCode('validation_failed'));
  });

  it('lets the creator, an assignee and a problem editor post, even on a closed ticket, and nobody else', async () => {
    const ticket = await createTicket(api, {
      creator: people.filer.id,
      assignees: [people.assignee.id],
      isOpen: false,
    });
    const message = dataOf<TicketMessageResponse>(
      await post('filer', ticketUrl(ticket._id, '/messages'), {
        body: 'still broken',
      }).expect(201),
    );
    expect(message.author.username).toBe('filer');
    expect(message.bodyHtml).toContain('still broken');
    await post('assignee', ticketUrl(ticket._id, '/messages'), {
      body: 'ack',
    }).expect(201);
    await post('outsider', ticketUrl(ticket._id, '/messages'), {
      body: 'hi',
    }).expect(403);
    await post('filer', ticketUrl(newId(), '/messages'), { body: 'hi' }).expect(
      404,
    );
    await post('filer', ticketUrl(ticket._id, '/messages'), {
      body: ' ',
    }).expect(400);
    const stored = (await api.tickets.findById(ticket._id))!;
    expect(stored).toMatchObject({ messageCount: 3 });
    expect(stored.messages).toHaveLength(3);
    const muted = await createTicket(api, { creator: people.muted.id });
    await post('muted', ticketUrl(muted._id, '/messages'), {
      body: 'hi',
    }).expect(403);
  });

  it('refuses a message over the rate limit before rendering it; a body the renderer refuses costs a hit', async () => {
    const ticket = await createTicket(api, { creator: people.filer.id });
    const refuse = jest
      .spyOn(markup, 'renderField')
      .mockImplementationOnce(() => {
        throw new AppError('validation_failed', 400, 'Too much math');
      });
    await post('filer', ticketUrl(ticket._id, '/messages'), {
      body: 'refused',
    }).expect(400);
    refuse.mockRestore();
    for (let index = 0; index < TICKET_MESSAGE_LIMIT - 1; index += 1)
      await post('filer', ticketUrl(ticket._id, '/messages'), {
        body: `reply ${index}`,
      }).expect(201);
    const render = jest.spyOn(markup, 'renderField');
    await post('filer', ticketUrl(ticket._id, '/messages'), { body: 'more' })
      .expect(429)
      .expect(errorCode('rate_limited'));
    expect(render).not.toHaveBeenCalled();
    render.mockRestore();
  });

  it('keeps at most 500 messages under parallel posts', async () => {
    const filler = Array.from({ length: 498 }, () => ({
      _id: newId(),
      user: people.filer.id,
      body: 'x',
      bodyHtml: '<p>x</p>',
      createdAt: new Date(),
    }));
    const ticket = await createTicket(api, {
      creator: people.filer.id,
      messages: filler,
      messageCount: 498,
    });
    const statuses = (
      await Promise.all(
        [0, 1, 2, 3, 4].map((index) =>
          post('filer', ticketUrl(ticket._id, '/messages'), {
            body: `race ${index}`,
          }),
        ),
      )
    ).map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(2);
    expect(statuses.filter((status) => status === 409)).toHaveLength(3);
    const stored = (await api.tickets.findById(ticket._id))!;
    expect(stored.messages).toHaveLength(500);
    expect(stored.messageCount).toBe(500);
    await post('filer', ticketUrl(ticket._id, '/messages'), { body: 'over' })
      .expect(409)
      .expect(errorCode('conflict'));
  });

  it('answers a reply that would take the ticket past the 16 MB document limit as a full ticket', async () => {
    const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
    const filler = (length: number) => ({
      _id: newId(),
      user: people.contestAuthor.id,
      body: 'x',
      bodyHtml: 'y'.repeat(length),
      createdAt: new Date(),
    });
    const ticket = await createTicket(api, {
      creator: people.contestAuthor.id,
      messages: [filler(16_000_000)],
    });
    const sizeOf = async () =>
      (
        await api.tickets.aggregate<{ size: number }>([
          { $match: { _id: toUuid(uuidStr(ticket._id)) } },
          { $project: { size: { $bsonSize: '$$ROOT' } } },
        ])
      )[0].size;
    // 64 bytes short of the limit: any reply lands just past it.
    await api.tickets.updateOne(
      { _id: ticket._id },
      {
        $set: {
          messages: [
            filler(16_000_000 + MAX_DOCUMENT_BYTES - 64 - (await sizeOf())),
          ],
        },
      },
    );
    expect(await sizeOf()).toBe(MAX_DOCUMENT_BYTES - 64);
    await post('contestAuthor', ticketUrl(ticket._id, '/messages'), {
      body: 'one more',
    })
      .expect(409)
      .expect(errorCode('conflict'));
  });
});
