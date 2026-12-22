import '@fastify/cookie';
import { FastifyReply } from 'fastify';
import { SESSION_TTL_SECONDS } from './session.service';

/**
 * `__Host-`: the browser takes it only Secure, so local http uses the plain name, and only without Domain, so no
 * sibling subdomain can set it.
 */
const sessionCookieName = (secure: boolean) =>
  secure ? '__Host-qhhoj_session' : 'qhhoj_session';

/** The session id of the request. */
export const readSessionCookie = (
  cookies: Record<string, string | undefined>,
  secure: boolean,
) => cookies[sessionCookieName(secure)];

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

/** A browser drops a `__Host-` Set-Cookie, a deleting one too, unless it is Secure with Path=/. */
export const clearSessionCookie = (reply: FastifyReply, secure: boolean) =>
  reply.clearCookie(sessionCookieName(secure), { path: '/', secure });
