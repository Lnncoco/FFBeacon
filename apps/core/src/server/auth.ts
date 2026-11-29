import { timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

export const SESSION_COOKIE = 'ffbeacon_session';

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_NAMES.has(hostname);
}

/**
 * interface.md §4.3: a request carrying `Origin` must come from the local UI.
 * Same-origin navigations send no Origin header; CLI requests carry none.
 */
export function isAllowedOrigin(origin: string, port: number): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:') {
      return false;
    }
    if (!isLoopbackHostname(url.hostname)) {
      return false;
    }
    const originPort = url.port ? Number(url.port) : 80;
    return originPort === port;
  } catch {
    return false;
  }
}

export function isAllowedHost(host: string | undefined): boolean {
  if (!host) {
    return true;
  }
  try {
    const url = new URL(`http://${host}`);
    return isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

export function hasValidToken(c: Context, token: string): boolean {
  const header = c.req.header('authorization');
  if (!header?.startsWith('Bearer ')) {
    return false;
  }
  return safeEqual(header.slice('Bearer '.length), token);
}

export function hasValidSession(c: Context, token: string): boolean {
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie !== undefined && safeEqual(cookie, token);
}

export function isAuthorized(c: Context, token: string): boolean {
  return hasValidToken(c, token) || hasValidSession(c, token);
}

/** Session cookie issued by `GET /`; the token never appears in a URL. */
export function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
