import {
  activitySessionKey,
  classifyUserAgent,
  isTrackedPath,
  redactCredentials,
  stripQuery,
} from './user-activity';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

describe('user activity rules', () => {
  it('strips the query string and bounds the length', () => {
    expect(
      stripQuery(
        '/api/internal/auth/social/github/callback?code=s3cret&state=x',
      ),
    ).toBe('/api/internal/auth/social/github/callback');
    expect(stripQuery('/a'.repeat(400))).toHaveLength(500);
  });

  it('redacts link credentials in paths and referers, leaving the rest', () => {
    expect(
      redactCredentials('/api/internal/public-rankings/Zk3-secret_token'),
    ).toBe('/api/internal/public-rankings/:token');
    expect(
      redactCredentials('https://oj.example/public-rankings/abc/extra'),
    ).toBe('https://oj.example/public-rankings/:token/extra');
    for (const route of ['public-ranking', 'reset-password', 'activate'])
      expect(redactCredentials(`https://oj.example/${route}/live-secret`)).toBe(
        `https://oj.example/${route}/:token`,
      );
    expect(redactCredentials('/api/internal/auth/activate/resend')).toBe(
      '/api/internal/auth/activate/resend',
    );
    expect(redactCredentials('https://oj.example/problems/activate/x')).toBe(
      'https://oj.example/problems/activate/x',
    );
    expect(redactCredentials('/api/internal/contests/r42/ranking')).toBe(
      '/api/internal/contests/r42/ranking',
    );
  });

  it('redacts share codes in paths and referers, not the fixed share routes', () => {
    const redacted = {
      '/api/internal/shares/abcdefghjk': '/api/internal/shares/:token',
      '/api/internal/shares/abcdefghjk/raw': '/api/internal/shares/:token/raw',
      '/api/internal/shares/abcdefghjk/reports/settle':
        '/api/internal/shares/:token/reports/settle',
      'https://oj.example/c/abcdefghjk': 'https://oj.example/c/:token',
    };
    for (const [path, expected] of Object.entries(redacted))
      expect(redactCredentials(path)).toBe(expected);
    for (const path of [
      '/api/internal/shares',
      '/api/internal/shares/reports',
      '/api/internal/shares/submissions',
      '/api/internal/shares/pastes',
      '/api/internal/contests/c/ranking',
    ])
      expect(redactCredentials(path)).toBe(path);
  });

  it('skips noise, the staff API itself and the SPA polls, tracks everything else', () => {
    for (const path of [
      '/healthz',
      '/media/images/a.png',
      '/api/internal/events/tickets',
      '/api/internal/admin/user-activity/logs',
      '/api/internal/openapi.json',
      '/api/internal/auth/me',
      '/api/internal/site',
    ])
      expect(isTrackedPath(path)).toBe(false);
    for (const path of [
      '/api/internal/problems',
      '/api/internal/admin/settings',
      '/api/internal/site/pages',
      '/api/internal/sitemap',
      '/api/internal/auth/me2',
    ])
      expect(isTrackedPath(path)).toBe(true);
  });

  describe('session keys', () => {
    const base = {
      sessionId: null,
      userId: null,
      ip: '1.2.3.4',
      userAgent: 'UA',
    };
    it('hashes: never contains the session id, is stable, differs per source', () => {
      const cookie = activitySessionKey({
        ...base,
        sessionId: 'raw-session-id',
        userId: 'u1',
      });
      expect(cookie).toMatch(/^[0-9a-f]{64}$/);
      expect(cookie).not.toContain('raw-session-id');
      expect(
        activitySessionKey({
          ...base,
          sessionId: 'raw-session-id',
          userId: 'u1',
        }),
      ).toBe(cookie);
      const token = activitySessionKey({ ...base, userId: 'u1' });
      const anonymous = activitySessionKey(base);
      expect(new Set([cookie, token, anonymous]).size).toBe(3);
    });
  });

  describe('classifyUserAgent', () => {
    it('reads browser, os and device', () => {
      expect(classifyUserAgent(IPHONE)).toEqual({
        deviceType: 'mobile',
        browser: 'Safari',
        os: 'iOS',
      });
    });
    it('recognises bots, tablets and the unknown', () => {
      expect(
        classifyUserAgent(
          'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        ).deviceType,
      ).toBe('bot');
      expect(classifyUserAgent('curl/8.0').deviceType).toBe('bot');
      expect(
        classifyUserAgent(
          'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari',
        ).deviceType,
      ).toBe('tablet');
      expect(classifyUserAgent('')).toEqual({
        deviceType: 'unknown',
        browser: '',
        os: '',
      });
    });
  });
});
