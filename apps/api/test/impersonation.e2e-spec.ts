import { REDIS } from '@libs/common';

import Redis from 'ioredis';

import {
  ApiTest,
  createUser,
  errorCode,
  sessionCookie,
  setupApiTest,
} from './setup';
import { SessionResponse } from '../src/modules/auth/core/dto/session.response';

const AUTH = '/api/internal/auth';
const IMPERSONATE = `${AUTH}/impersonate`;
const sessionOf = (response: { body: unknown }) =>
  (response.body as { data: SessionResponse }).data;
const cookieFrom = (headers: Record<string, unknown>) =>
  String((headers['set-cookie'] as string[])[0]).split(';')[0];

describe('impersonation', () => {
  let api: ApiTest;
  let adminId: string;
  let aliceId: string;
  let rootId: string;
  beforeAll(async () => {
    api = await setupApiTest();
    adminId = (
      await createUser(api.users, {
        username: 'admin',
        email: 'admin@example.com',
        isSuperuser: true,
      })
    )._id;
    aliceId = (await createUser(api.users, {}))._id;
    rootId = (
      await createUser(api.users, {
        username: 'root',
        email: 'root@example.com',
        isSuperuser: true,
      })
    )._id;
    await createUser(api.users, {
      username: 'dave',
      email: 'dave@example.com',
      isActive: false,
    });
    await createUser(api.users, {
      username: 'bob',
      email: 'bob@example.com',
    });
  });
  afterAll(() => api.teardown());
  beforeEach(async () => {
    const redis = api.app.get<Redis>(REDIS);
    const keys = await redis.keys('rate:*');
    if (keys.length) await redis.del(...keys);
  });

  const login = async (username: string) => {
    const response = await api
      .http()
      .post(`${AUTH}/login`)
      .send({ username, password: 'correct horse battery' })
      .expect(200);
    return {
      cookie: cookieFrom(response.headers),
      csrf: sessionOf(response).csrfToken!,
    };
  };
  const post = (
    path: string,
    session: { cookie: string; csrf: string },
    body: object = {},
  ) =>
    api
      .http()
      .post(path)
      .set('Cookie', session.cookie)
      .set('X-CSRF-Token', session.csrf)
      .send(body);
  const me = (session: { cookie: string }) =>
    api.http().get(`${AUTH}/me`).set('Cookie', session.cookie);
  /** Logs in as admin and impersonates `userId`; returns the impersonation session. */
  const impersonate = async (userId: string) => {
    const response = await post(
      `${IMPERSONATE}/${userId}`,
      await login('admin'),
    ).expect(200);
    return {
      cookie: cookieFrom(response.headers),
      csrf: sessionOf(response).csrfToken!,
    };
  };

  it('impersonates a user, replacing the admin session, and stops back to the admin', async () => {
    const admin = await login('admin');
    const started = await post(`${IMPERSONATE}/${aliceId}`, admin).expect(200);
    const alice = {
      cookie: cookieFrom(started.headers),
      csrf: sessionOf(started).csrfToken!,
    };
    expect(sessionOf(started).user!.username).toBe('alice');
    expect(sessionOf(started).impersonatorId).toBe(adminId);
    await me(admin).expect(401);
    const current = await me(alice).expect(200);
    expect(sessionOf(current).user!.id).toBe(aliceId);
    expect(sessionOf(current).impersonatorId).toBe(adminId);

    const stopped = await post(`${IMPERSONATE}/stop`, alice).expect(200);
    expect(sessionOf(stopped).user!.id).toBe(adminId);
    expect(sessionOf(stopped).impersonatorId).toBeNull();
    await me(alice).expect(401);
    const restored = await me({ cookie: cookieFrom(stopped.headers) }).expect(
      200,
    );
    expect(sessionOf(restored).user!.id).toBe(adminId);
    expect(sessionOf(restored).impersonatorId).toBeNull();
  });

  it('records who acted as whom, from start to end, in the audit log', async () => {
    await api.revisions.deleteMany({});
    await post(`${IMPERSONATE}/stop`, await impersonate(aliceId)).expect(200);
    await post(`${AUTH}/logout`, await impersonate(aliceId)).expect(204);
    await post(`${AUTH}/logout`, await login('bob')).expect(204);
    const rows = await api.revisions
      .find({ entity: 'user' })
      .sort({ _id: 1 })
      .lean();
    expect(
      rows.map((row) => [row.action, String(row.userId), String(row.entityId)]),
    ).toEqual(
      ['start', 'stop', 'start', 'stop'].map((step) => [
        `impersonate_${step}`,
        adminId,
        aliceId,
      ]),
    );
  });

  it('refuses non-superusers', async () => {
    await post(`${IMPERSONATE}/${aliceId}`, await login('bob'))
      .expect(403)
      .expect(errorCode('forbidden'));
  });

  it('refuses to impersonate a superuser', async () => {
    await post(`${IMPERSONATE}/${rootId}`, await login('admin'))
      .expect(403)
      .expect(errorCode('forbidden'));
  });

  it('answers 404 for unknown, malformed and inactive targets', async () => {
    const admin = await login('admin');
    const inactive = (await api.users.findOne({ username: 'dave' }))!._id;
    for (const target of [
      '01900000-0000-7000-8000-000000000000',
      'not-a-uuid',
      '%27%20OR%201',
      inactive,
    ])
      await post(`${IMPERSONATE}/${target}`, admin)
        .expect(404)
        .expect(errorCode('not_found'));
  });

  it('restores the admin with a passed second factor', async () => {
    await api.users.updateOne(
      { _id: adminId },
      { isTotpEnabled: true, totpKey: 'stored-key' },
    );
    const { id, session } = await api.sessions.create({
      userId: aliceId,
      twoFaPassed: true,
      passwordPwned: false,
      impersonatorId: adminId,
    });
    const stopped = await post(`${IMPERSONATE}/stop`, {
      cookie: sessionCookie(id),
      csrf: session.csrf,
    }).expect(200);
    await api.users.updateOne({ _id: adminId }, { isTotpEnabled: false });
    expect(sessionOf(stopped).user!.id).toBe(adminId);
    expect(sessionOf(stopped).twoFactorRequired).toBe(false);
    expect(sessionOf(stopped).passwordChangeRequired).toBe(false);
  });

  it('ends the impersonation session when the impersonator is demoted', async () => {
    const alice = await impersonate(aliceId);
    await api.users.updateOne({ _id: adminId }, { isSuperuser: false });
    try {
      await me(alice).expect(401).expect(errorCode('unauthorized'));
      expect(await api.sessions.get(alice.cookie.split('=')[1])).toBeNull();
    } finally {
      await api.users.updateOne({ _id: adminId }, { isSuperuser: true });
    }
  });

  it('ends the impersonation when the impersonator signs out everywhere, and refuses to stop back', async () => {
    const alice = await impersonate(aliceId);
    await post(`${AUTH}/logout-all`, await login('admin')).expect(204);
    await post(`${IMPERSONATE}/stop`, alice)
      .expect(401)
      .expect(errorCode('unauthorized'));
    await me(alice).expect(401);
  });

  it('refuses every account-security and personal-data route while impersonating', async () => {
    const alice = await impersonate(aliceId);
    const routes = [
      ['post', `${AUTH}/2fa/totp/enroll`],
      ['post', `${AUTH}/2fa/totp/confirm`],
      ['post', `${AUTH}/2fa/totp/disable`],
      ['post', `${AUTH}/2fa/totp/scratch-codes`],
      ['get', `${AUTH}/2fa/totp/scratch-codes`],
      ['post', `${AUTH}/2fa/webauthn/register/options`],
      ['post', `${AUTH}/2fa/webauthn/register/verify`],
      ['delete', `${AUTH}/2fa/webauthn/credentials/abc`],
      ['post', `${AUTH}/token/regenerate`],
      ['post', `${AUTH}/password/change`],
      ['post', `${AUTH}/logout-all`],
      ['post', '/api/internal/profile/data'],
      ['get', '/api/internal/profile/data/download'],
    ] as const;
    for (const [method, path] of routes)
      await api
        .http()
        [method](path)
        .set('Cookie', alice.cookie)
        .set('X-CSRF-Token', alice.csrf)
        .send({})
        .expect(403)
        .expect(errorCode('forbidden'));
    await api
      .http()
      .get(`${AUTH}/2fa/webauthn/credentials`)
      .set('Cookie', alice.cookie)
      .expect(403)
      .expect(errorCode('forbidden'));
    await api
      .http()
      .patch('/api/internal/profile')
      .set('Cookie', alice.cookie)
      .set('X-CSRF-Token', alice.csrf)
      .send({})
      .expect(200);
    await post(`${AUTH}/2fa/totp/enroll`, await login('bob'), {
      currentPassword: 'correct horse battery',
    }).expect(201);
  });

  it('refuses sign-out-everywhere while impersonating and keeps the target sessions', async () => {
    const aliceOwn = await login('alice');
    const alice = await impersonate(aliceId);
    await post(`${AUTH}/logout-all`, alice)
      .expect(403)
      .expect(errorCode('forbidden'))
      .expect(({ body }: { body: { error: { message: string } } }) =>
        expect(body.error.message).toBe('Not allowed while impersonating'),
      );
    await me(alice).expect(200);
    await me(aliceOwn).expect(200);
  });
});
