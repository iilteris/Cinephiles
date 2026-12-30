import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { env } from '../../config/env.js';
import { REFRESH_TTL_MS } from '../../utils/jwt.js';
import { ForbiddenError } from '../../utils/errors.js';

// The refresh token lives only in this cookie. HttpOnly keeps it out of reach of page
// scripts, so an XSS payload cannot read it and use it somewhere else.
export const REFRESH_COOKIE = 'cp_refresh';

// SameSite=Strict: the frontend and the API must be on the same site (one origin, or
// subdomains of one domain). Path: only the auth endpoints receive the cookie.
// Secure in production or behind https; development runs on plain http.
const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: env.NODE_ENV === 'production' || env.APP_URL.startsWith('https:'),
  sameSite: 'strict',
  path: '/api/auth',
});

export function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, { ...cookieOptions(), maxAge: REFRESH_TTL_MS });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
}

// A second cookie of the same name can only come from elsewhere on the site, such as a
// sibling subdomain setting one with a narrower path, which the browser sends first.
// Using it would log the visitor into another account, so then neither is used.
export function readRefreshCookie(req: Request): string | undefined {
  const values = (req.headers.cookie?.split(';') ?? []).flatMap((pair) => {
    const eq = pair.indexOf('=');
    if (eq === -1 || pair.slice(0, eq).trim() !== REFRESH_COOKIE) return [];
    return [pair.slice(eq + 1).trim()];
  });
  if (values.length !== 1 || !values[0]) return undefined;
  try {
    return decodeURIComponent(values[0]);
  } catch {
    return undefined;
  }
}

// Endpoints that set or read the cookie require this header. An HTML form on another
// site can post to them but cannot add a header, and a script on another origin can
// add one only after a CORS preflight, which fails for any origin but CORS_ORIGIN.
// Without it, another site could log the visitor into the attacker's account.
export const CSRF_HEADER = 'X-Requested-With';

export const requireCsrfHeader: RequestHandler = (req, _res, next) => {
  if (req.get(CSRF_HEADER) !== 'XMLHttpRequest') {
    return next(new ForbiddenError(`${CSRF_HEADER} header eksik`));
  }
  next();
};
