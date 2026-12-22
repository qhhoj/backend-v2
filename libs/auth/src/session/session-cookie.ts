import '@fastify/cookie';
import { FastifyReply } from 'fastify';
import { SESSION_TTL_SECONDS, type SessionData } from './session.service';

/** `__Host-`: the browser takes it only Secure, Path=/ and without Domain, so a sibling subdomain cannot plant one. */
export const SESSION_COOKIE = '__Host-qhhoj_session';
/**
 * The cookie name without `__Host-`. It is used when Secure is off, and in
 * secure mode some sessions are still accepted under it.
 */
export const LEGACY_SESSION_COOKIE = 'qhhoj_session';

/** `__Host-` needs Secure: with COOKIE_SECURE=false (local http) the cookie keeps the plain name. */
const sessionCookieName = (secure: boolean) =>
  secure ? SESSION_COOKIE : LEGACY_SESSION_COOKIE;

/**
 * The parallel requests of a page load all carry the plain name, so it stays
 * valid this long after the first one reissues the cookie.
 */
export const LEGACY_COOKIE_GRACE_MS = 60_000;

/**
 * The plain name is valid for a session never issued as `__Host-`, or for a
 * short grace window after a plain-name request reissued it.
 */
export const acceptsLegacyCookie = (
  session: Pick<SessionData, 'hostCookie' | 'hostCookieMarkedAt'>,
  now: number,
) =>
  !session.hostCookie ||
  now - session.hostCookieMarkedAt < LEGACY_COOKIE_GRACE_MS;

export interface SessionCookie {
  /**
   * The session id of the request. The `__Host-` cookie wins over the plain
   * name.
   */
  id: string | undefined;
  /**
   * The id came under the plain name only. `acceptsLegacyCookie` decides
   * whether it is valid, and the cookie is then reissued.
   */
  fromLegacy: boolean;
  /** An old-name cookie came along (secure mode): expire it. */
  legacySent: boolean;
}

export function readSessionCookie(
  cookies: Record<string, string | undefined>,
  secure: boolean,
): SessionCookie {
  const current = cookies[sessionCookieName(secure)];
  const legacy = secure ? cookies[LEGACY_SESSION_COOKIE] : undefined;
  return {
    id: current ?? legacy,
    fromLegacy: current === undefined && legacy !== undefined,
    legacySent: legacy !== undefined,
  };
}

export const setSessionCookie = (
  reply: FastifyReply,
  id: string,
  secure: boolean,
) =>
  reply.setCookie(sessionCookieName(secure), id, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

export interface CookieSite {
  cookieSecure: boolean;
  siteUrl: string;
}

/**
 * Expires the plain name on the host and on the site's domain, where a sibling
 * subdomain can plant it. The guard refuses other planted copies for a
 * `hostCookie` session.
 */
export const clearLegacySessionCookie = (
  reply: FastifyReply,
  site: CookieSite,
) => {
  const domain = new URL(site.siteUrl).hostname;
  reply.clearCookie(LEGACY_SESSION_COOKIE, { path: '/', secure: true });
  for (const path of ['/', '/api'])
    reply.clearCookie(LEGACY_SESSION_COOKIE, { domain, path, secure: true });
};

/** A browser drops a `__Host-` Set-Cookie, a deleting one too, unless it is Secure with Path=/. */
export const clearSessionCookie = (reply: FastifyReply, site: CookieSite) => {
  const secure = site.cookieSecure;
  reply.clearCookie(sessionCookieName(secure), { path: '/', secure });
  if (secure) clearLegacySessionCookie(reply, site);
};
