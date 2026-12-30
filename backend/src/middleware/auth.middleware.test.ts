import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';

// prisma tamamen sahtelenir: testler veritabanına bağlanmaz.
vi.mock('../config/db.js', () => ({
  prisma: { user: { findUnique: vi.fn() } },
}));

import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { JWT_ISSUER, signAccessToken } from '../utils/jwt.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import { optionalAuth, requireAuth, requireRole } from './auth.middleware.js';

const userToken = signAccessToken({ sub: 'u1', username: 'demo', role: 'USER', ver: 0 });
const legacyToken = jwt.sign({ sub: 'u1', username: 'demo', role: 'USER' }, env.JWT_ACCESS_SECRET, {
  expiresIn: '15m',
  issuer: JWT_ISSUER,
});

function makeReq(authorization?: string, auth?: Request['auth']): Request {
  return { headers: { authorization }, auth } as Request;
}

// Middleware'i çalıştırır; next'e verilen argümanı (hata ya da undefined) döner.
async function run(
  handler: (req: Request, res: Response, next: (err?: unknown) => void) => unknown,
  req: Request,
): Promise<unknown> {
  return new Promise((resolve) => {
    void handler(req, {} as Response, resolve);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('requireAuth', () => {
  it.each([
    ['header yoksa', undefined],
    ['Bearer şeması değilse', `Basic ${userToken}`],
    ['token geçersizse', 'Bearer bozuk-token'],
  ])('%s UnauthorizedError ile durdurur', async (_label, header) => {
    const err = await run(requireAuth, makeReq(header));
    expect(err).toBeInstanceOf(UnauthorizedError);
  });

  it('token geçerli olsa da silinmiş kullanıcıyı reddeder', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const err = await run(requireAuth, makeReq(`Bearer ${userToken}`));
    expect(err).toBeInstanceOf(UnauthorizedError);
  });

  it('token geçerli olsa da askıya alınmış hesabı ForbiddenError ile reddeder', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'USER',
      isSuspended: true,
      tokenVersion: 1,
    } as never);
    const err = await run(requireAuth, makeReq(`Bearer ${userToken}`));
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it('rolü token yerine veritabanından alır', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'ADMIN',
      isSuspended: false,
      tokenVersion: 0,
    } as never);
    const req = makeReq(`Bearer ${userToken}`);
    const err = await run(requireAuth, req);
    expect(err).toBeUndefined();
    expect(req.auth).toMatchObject({ sub: 'u1', username: 'demo', role: 'ADMIN' });
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { role: true, isSuspended: true, tokenVersion: true },
    });
  });

  it('rejects a token whose version does not match the database', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 1,
    } as never);
    const err = await run(requireAuth, makeReq(`Bearer ${userToken}`));
    expect(err).toBeInstanceOf(UnauthorizedError);
  });

  it('accepts a legacy token without ver at version 0 and rejects it at version 1', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 0,
    } as never);
    const okReq = makeReq(`Bearer ${legacyToken}`);
    expect(await run(requireAuth, okReq)).toBeUndefined();
    expect(okReq.auth).toMatchObject({ sub: 'u1', role: 'USER' });

    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 1,
    } as never);
    const staleReq = makeReq(`Bearer ${legacyToken}`);
    expect(await run(requireAuth, staleReq)).toBeInstanceOf(UnauthorizedError);
  });
});

describe('optionalAuth', () => {
  it('header yoksa kimliksiz devam eder', async () => {
    const req = makeReq();
    expect(await run(optionalAuth, req)).toBeUndefined();
    expect(req.auth).toBeUndefined();
  });

  it('geçersiz token’ı hata vermeden yok sayar', async () => {
    const req = makeReq('Bearer bozuk-token');
    expect(await run(optionalAuth, req)).toBeUndefined();
    expect(req.auth).toBeUndefined();
  });

  it('geçerli token ile req.auth doldurulur', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 0,
    } as never);
    const req = makeReq(`Bearer ${userToken}`);
    expect(await run(optionalAuth, req)).toBeUndefined();
    expect(req.auth).toMatchObject({ sub: 'u1', role: 'USER' });
  });
});

describe('optionalAuth account state', () => {
  it.each([
    ['suspended', { role: 'USER', isSuspended: true, tokenVersion: 0 }],
    ['deleted', null],
    ['stale token version', { role: 'USER', isSuspended: false, tokenVersion: 1 }],
  ])('treats the token of a %s account as anonymous', async (_label, found) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(found as never);
    const req = makeReq(`Bearer ${userToken}`);
    expect(await run(optionalAuth, req)).toBeUndefined();
    expect(req.auth).toBeUndefined();
  });

  it('accepts a legacy token without ver at version 0 and treats it as anonymous at version 1', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 0,
    } as never);
    const okReq = makeReq(`Bearer ${legacyToken}`);
    expect(await run(optionalAuth, okReq)).toBeUndefined();
    expect(okReq.auth).toMatchObject({ sub: 'u1', role: 'USER' });

    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 1,
    } as never);
    const staleReq = makeReq(`Bearer ${legacyToken}`);
    expect(await run(optionalAuth, staleReq)).toBeUndefined();
    expect(staleReq.auth).toBeUndefined();
  });

  it('passes a database failure on instead of hiding it', async () => {
    const dbError = new Error('db down');
    vi.mocked(prisma.user.findUnique).mockRejectedValue(dbError);
    expect(await run(optionalAuth, makeReq(`Bearer ${userToken}`))).toBe(dbError);
  });
});

describe('requireRole', () => {
  const adminOnly = requireRole('ADMIN');

  it('kimlik yoksa UnauthorizedError döner', async () => {
    expect(await run(adminOnly, makeReq())).toBeInstanceOf(UnauthorizedError);
  });

  it('rol yetmiyorsa ForbiddenError döner', async () => {
    const req = makeReq(undefined, { sub: 'u1', username: 'demo', role: 'USER' });
    expect(await run(adminOnly, req)).toBeInstanceOf(ForbiddenError);
  });

  it('izin verilen rol geçer', async () => {
    const req = makeReq(undefined, { sub: 'u1', username: 'demo', role: 'ADMIN' });
    expect(await run(adminOnly, req)).toBeUndefined();
  });
});
