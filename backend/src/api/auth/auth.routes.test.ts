import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('./auth.service.js', () => ({
  requestPasswordReset: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  assertUsernameAvailable: vi.fn(),
  verifyEmail: vi.fn(),
  refresh: vi.fn(),
  logout: vi.fn(),
}));

import { createApp } from '../../app.js';
import {
  assertUsernameAvailable,
  login,
  logout,
  refresh,
  register,
  requestPasswordReset,
  verifyEmail,
} from './auth.service.js';
import { ConflictError } from '../../utils/errors.js';

const forgot = () =>
  request(createApp()).post('/api/auth/forgot-password').send({ email: 'a@example.com' });

const CSRF = { 'X-Requested-With': 'XMLHttpRequest' };
const session = { user: { id: 'u1' }, accessToken: 'access-1', refreshToken: 'refresh-1' };

const cookiesOf = (res: request.Response): string[] => {
  const header = res.headers['set-cookie'] as unknown;
  if (!header) return [];
  return Array.isArray(header) ? header : [String(header)];
};
const refreshCookieOf = (res: request.Response) =>
  cookiesOf(res).find((c) => c.startsWith('cp_refresh='));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(login).mockResolvedValue(session as never);
  vi.mocked(register).mockResolvedValue();
  vi.mocked(assertUsernameAvailable).mockResolvedValue();
  vi.mocked(verifyEmail).mockResolvedValue({ purpose: 'signup' });
  vi.mocked(refresh).mockResolvedValue({ ...session, refreshToken: 'refresh-2' } as never);
  vi.mocked(logout).mockResolvedValue();
});

describe('POST /api/auth/forgot-password', () => {
  // Waiting for the email would make the answer slower for registered addresses.
  it('answers without waiting for the work to finish', async () => {
    vi.mocked(requestPasswordReset).mockReturnValue(new Promise(() => undefined));
    expect((await forgot().timeout(1000)).status).toBe(202);
  });

  it('gives the same answer when the work fails', async () => {
    vi.mocked(requestPasswordReset).mockRejectedValue(new Error('db down'));
    expect((await forgot()).status).toBe(202);
  });
});

describe('POST /api/auth/register', () => {
  const signUp = () =>
    request(createApp())
      .post('/api/auth/register')
      .set(CSRF)
      .send({ email: 'a@example.com', username: 'demo', password: 'secret-pass' });

  // A registered email is handled in the work after the answer: waiting for it would
  // make the answer differ in timing, and failing on it would reveal the address.
  it('answers without waiting for the work to finish', async () => {
    vi.mocked(register).mockReturnValue(new Promise(() => undefined));
    const res = await signUp().timeout(1000);
    expect(res.status).toBe(202);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'a@example.com', username: 'demo' }),
    );
  });

  it('gives the same answer when the work fails', async () => {
    const ok = await signUp();
    vi.mocked(register).mockRejectedValue(new Error('db down'));
    const failed = await signUp();
    expect(failed.status).toBe(ok.status);
    expect(failed.body).toEqual(ok.body);
  });

  it('logs nobody in', async () => {
    const res = await signUp();
    expect(res.body).not.toHaveProperty('accessToken');
    expect(refreshCookieOf(res)).toBeUndefined();
  });

  it('refuses a taken username before doing any work', async () => {
    vi.mocked(assertUsernameAvailable).mockRejectedValue(new ConflictError('taken'));
    expect((await signUp()).status).toBe(409);
    expect(register).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/verify-email', () => {
  const token = 'a'.repeat(64);

  it('verifies the token from the link and says what it confirmed', async () => {
    vi.mocked(verifyEmail).mockResolvedValue({ purpose: 'change' });
    const res = await request(createApp()).post('/api/auth/verify-email').send({ token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ purpose: 'change' });
    expect(verifyEmail).toHaveBeenCalledWith(token);
  });

  it.each([
    ['no token', {}],
    ['a token that no link carries', { token: 'abc' }],
  ])('refuses a request with %s', async (_label, body) => {
    const res = await request(createApp()).post('/api/auth/verify-email').send(body);
    expect(res.status).toBe(400);
    expect(verifyEmail).not.toHaveBeenCalled();
  });
});

describe('refresh token cookie', () => {
  const credentials = { identifier: 'demo', password: 'secret-pass' };

  it('puts the refresh token in an HttpOnly cookie on login, not in the body', async () => {
    const res = await request(createApp()).post('/api/auth/login').set(CSRF).send(credentials);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: { id: 'u1' }, accessToken: 'access-1' });
    const cookie = refreshCookieOf(res);
    expect(cookie).toMatch(/^cp_refresh=refresh-1;/);
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=Strict/i);
    expect(cookie).toMatch(/; Path=\/api\/auth(;|$)/);
    expect(cookie).toMatch(/; Max-Age=604800(;|$)/);
  });

  it('rotates the token it reads from the cookie', async () => {
    const res = await request(createApp())
      .post('/api/auth/refresh')
      .set(CSRF)
      .set('Cookie', 'theme=dark; cp_refresh=refresh-1');
    expect(res.status).toBe(200);
    expect(refresh).toHaveBeenCalledWith('refresh-1');
    expect(res.body).toEqual({ user: { id: 'u1' }, accessToken: 'access-1' });
    expect(refreshCookieOf(res)).toMatch(/^cp_refresh=refresh-2;/);
  });

  // The body is where an XSS payload would put a token it stole earlier
  it('ignores a refresh token sent in the body', async () => {
    const res = await request(createApp())
      .post('/api/auth/refresh')
      .set(CSRF)
      .send({ refreshToken: 'refresh-1' });
    expect(res.status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();
  });

  // Of two tabs refreshing at once, the loser must not delete the winner's new cookie
  it('keeps the cookie when the refresh fails', async () => {
    const { UnauthorizedError } = await import('../../utils/errors.js');
    vi.mocked(refresh).mockRejectedValue(new UnauthorizedError('Refresh token geçersiz'));
    const res = await request(createApp())
      .post('/api/auth/refresh')
      .set(CSRF)
      .set('Cookie', 'cp_refresh=refresh-1');
    expect(res.status).toBe(401);
    expect(refreshCookieOf(res)).toBeUndefined();
  });

  // A sibling subdomain can add a second cp_refresh cookie with a narrower path, which
  // the browser sends first; using it would log the visitor into another account.
  it('refuses a request that carries two refresh token cookies', async () => {
    const res = await request(createApp())
      .post('/api/auth/refresh')
      .set(CSRF)
      .set('Cookie', 'cp_refresh=planted; cp_refresh=refresh-1');
    expect(res.status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('revokes the cookie token on logout and clears the cookie', async () => {
    const res = await request(createApp())
      .post('/api/auth/logout')
      .set(CSRF)
      .set('Cookie', 'cp_refresh=refresh-1');
    expect(res.status).toBe(204);
    expect(logout).toHaveBeenCalledWith('refresh-1');
    const cookie = refreshCookieOf(res);
    expect(cookie).toMatch(/^cp_refresh=;/);
    expect(cookie).toMatch(/; Path=\/api\/auth(;|$)/);
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('clears the cookie and reports a failed server-side revocation', async () => {
    vi.mocked(logout).mockRejectedValueOnce(new Error('unavailable'));
    const res = await request(createApp())
      .post('/api/auth/logout')
      .set(CSRF)
      .set('Cookie', 'cp_refresh=refresh-1');
    expect(res.status).toBe(500);
    expect(refreshCookieOf(res)).toContain('cp_refresh=;');
  });

  it('clears the cookie on logout even without one', async () => {
    const res = await request(createApp()).post('/api/auth/logout').set(CSRF);
    expect(res.status).toBe(204);
    expect(logout).not.toHaveBeenCalled();
    expect(refreshCookieOf(res)).toMatch(/^cp_refresh=;/);
  });

  // A plain HTML form can post here from another site but cannot add a header; a
  // script on another origin can add one only after a CORS preflight that fails.
  it.each([
    ['login', () => request(createApp()).post('/api/auth/login').send(credentials)],
    [
      'login as a form',
      () => request(createApp()).post('/api/auth/login').type('form').send(credentials),
    ],
    [
      'register',
      () =>
        request(createApp())
          .post('/api/auth/register')
          .send({ email: 'a@example.com', username: 'demo', password: 'secret-pass' }),
    ],
    [
      'refresh',
      () => request(createApp()).post('/api/auth/refresh').set('Cookie', 'cp_refresh=refresh-1'),
    ],
    [
      'logout',
      () => request(createApp()).post('/api/auth/logout').set('Cookie', 'cp_refresh=refresh-1'),
    ],
  ])('refuses %s without the X-Requested-With header', async (_name, send) => {
    const res = await send();
    expect(res.status).toBe(403);
    expect(refreshCookieOf(res)).toBeUndefined();
    expect(login).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });
});

describe('secure cookie flag', () => {
  it('is set in production', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const { setRefreshCookie } = await import('./refreshCookie.js');
      const app = express().get('/', (_req, res) => {
        setRefreshCookie(res, 'refresh-1');
        res.end();
      });
      expect(refreshCookieOf(await request(app).get('/'))).toMatch(/; Secure/i);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('is set outside production when the API is served over https', async () => {
    vi.resetModules();
    vi.stubEnv('APP_URL', 'https://api.example.com');
    try {
      const { setRefreshCookie } = await import('./refreshCookie.js');
      const app = express().get('/', (_req, res) => {
        setRefreshCookie(res, 'refresh-1');
        res.end();
      });
      expect(refreshCookieOf(await request(app).get('/'))).toMatch(/; Secure/i);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('is left out outside production, where the API runs on plain http', async () => {
    const res = await request(createApp())
      .post('/api/auth/login')
      .set(CSRF)
      .send({ identifier: 'demo', password: 'secret-pass' });
    const cookie = refreshCookieOf(res);
    expect(cookie).toMatch(/^cp_refresh=refresh-1;/);
    expect(cookie).not.toMatch(/; Secure/i);
  });
});
