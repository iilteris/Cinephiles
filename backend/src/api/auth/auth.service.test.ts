import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

// prisma tamamen sahtelenir: testler veritabanına bağlanmaz.
vi.mock('../../config/db.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    user: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    list: { createMany: vi.fn() },
    refreshToken: {
      deleteMany: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    passwordResetToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    emailVerificationToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    pendingSignup: {
      create: vi.fn(),
      findUnique: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));
// bcrypt yavaş olduğu için şifre yardımcıları sahtelenir.
vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
}));
vi.mock('../../config/redis.js', () => import('../../testing/fakeRedis.js'));
vi.mock('../../services/email.service.js', () => ({
  sendPasswordResetEmail: vi.fn(),
  sendEmailVerification: vi.fn(),
  sendAccountExistsNotice: vi.fn(),
  sendEmailChangedNotice: vi.fn(),
}));

import { prisma } from '../../config/db.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import {
  sendAccountExistsNotice,
  sendEmailChangedNotice,
  sendEmailVerification,
  sendPasswordResetEmail,
} from '../../services/email.service.js';
import { signRefreshToken, verifyAccessToken, verifyRefreshToken } from '../../utils/jwt.js';
import { store as redisStore } from '../../testing/fakeRedis.js';
import { logger } from '../../utils/logger.js';
import {
  BadRequestError,
  ConflictError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../../utils/errors.js';
import {
  assertUsernameAvailable,
  login,
  logout,
  refresh,
  register,
  requestEmailChange,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
} from './auth.service.js';

const HOUR_MS = 3_600_000;
const IP = '1.1.1.1';

const user = {
  id: 'u1',
  email: 'demo@example.com',
  username: 'demo',
  passwordHash: 'hashed',
  displayName: 'Demo',
  avatarUrl: null,
  bio: null,
  location: null,
  language: 'TR',
  role: 'USER',
  isSuspended: false,
  emailVerified: true,
  tokenVersion: 0,
  favoriteContent: null,
  favoriteActorId: null,
  favoriteDirectorId: null,
  createdAt: new Date('2025-01-01'),
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

beforeEach(() => {
  vi.clearAllMocks();
  redisStore.clear();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
  // Hem callback (interaktif) hem dizi biçimindeki transaction'ı destekler.
  vi.mocked(prisma.$transaction).mockImplementation((async (arg: unknown) =>
    typeof arg === 'function' ? arg(prisma) : Promise.all(arg as unknown[])) as never);
  vi.mocked(prisma.refreshToken.create).mockResolvedValue({} as never);
  vi.mocked(prisma.refreshToken.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.passwordResetToken.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.emailVerificationToken.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.pendingSignup.deleteMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.pendingSignup.findUnique).mockResolvedValue(null);
  vi.mocked(hashPassword).mockResolvedValue('new-hash');
});

const uniqueViolation = (target: string) =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target: [target] },
  });

function tokenFromLink(link: string) {
  const url = new URL(link);
  expect(url.search).toBe('');
  expect(url.hash).toMatch(/^#token=[a-f0-9]{64}$/);
  return url.hash.slice('#token='.length);
}

// The raw token travels only in the link; the database keeps its digest
function sentVerification() {
  const [to, url, language, purpose] = vi.mocked(sendEmailVerification).mock.calls[0] ?? [];
  const token = tokenFromLink(url ?? '');
  return { to, token, language, purpose };
}

describe('assertUsernameAvailable', () => {
  it('refuses a taken username, in lower case', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'u1' } as never);
    await expect(assertUsernameAvailable('Demo')).rejects.toThrow(ConflictError);
    expect(vi.mocked(prisma.user.findUnique).mock.calls[0]?.[0].where).toEqual({
      username: 'demo',
    });
  });

  it('accepts a free username', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    await expect(assertUsernameAvailable('demo')).resolves.toBeUndefined();
  });
});

describe('register', () => {
  const input = { email: 'Demo@Example.com', username: 'Demo', password: 'secret123' };

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
  });

  // Anything a sign-up leaves behind, such as a reserved username, would let someone
  // find out whether the address was free
  it('creates no account and reserves no username before the link is opened', async () => {
    await register(input);
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('keeps the sign-up aside, in lower case, and sends a link whose digest it stores', async () => {
    await register({ ...input, displayName: 'Demo' });
    const saved = vi.mocked(prisma.pendingSignup.create).mock.calls[0]?.[0].data;
    expect(saved).toMatchObject({
      email: 'demo@example.com',
      username: 'demo',
      passwordHash: 'new-hash',
      displayName: 'Demo',
    });
    const { to, token, purpose } = sentVerification();
    expect(to).toBe('demo@example.com');
    expect(purpose).toBe('signup');
    expect(vi.mocked(sendEmailVerification).mock.calls[0]?.[4]).toBe('demo');
    expect(saved?.tokenHash).toBe(sha256(token));
  });

  // The sign-up answer is the same either way; only the address owner learns about it
  it('tells the owner of a registered address and keeps nothing', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ language: 'EN' } as never);
    await register(input);
    expect(prisma.pendingSignup.create).not.toHaveBeenCalled();
    expect(sendEmailVerification).not.toHaveBeenCalled();
    expect(sendAccountExistsNotice).toHaveBeenCalledWith('demo@example.com', 'EN');
  });

  it('hashes the password on both paths, so they take about as long', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ language: 'TR' } as never);
    await register(input);
    expect(hashPassword).toHaveBeenCalledWith('secret123');
  });

  it('sends at most 3 emails per hour to one address', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ language: 'TR' } as never);
    for (let i = 0; i < 5; i++) await register(input);
    expect(sendAccountExistsNotice).toHaveBeenCalledTimes(3);
  });
});

describe('requestEmailChange', () => {
  it('rejects a delayed request after a password change without invalidating newer links', async () => {
    await requestEmailChange('u1', 'new@example.com', 'EN', 'outdated');
    expect(prisma.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.emailVerificationToken.create).not.toHaveBeenCalled();
    expect(sendEmailVerification).not.toHaveBeenCalled();
  });

  it('sends a confirmation link to the new address', async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation(async ({ where }) =>
      where.id ? user as never : null);
    await requestEmailChange('u1', 'new@example.com', 'EN', user.passwordHash);
    expect(sentVerification()).toMatchObject({
      to: 'new@example.com',
      language: 'EN',
      purpose: 'change',
    });
    const saved = vi.mocked(prisma.emailVerificationToken.create).mock.calls[0]?.[0].data;
    expect(saved).toMatchObject({ userId: 'u1', email: 'new@example.com' });
    expect(saved?.tokenHash).toBe(sha256(sentVerification().token));
  });

  it('sends nothing to an address another account has', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(user as never)
      .mockResolvedValue({ id: 'u2' } as never);
    await requestEmailChange('u1', 'taken@example.com', 'EN', user.passwordHash);
    expect(sendEmailVerification).not.toHaveBeenCalled();
    expect(sendAccountExistsNotice).not.toHaveBeenCalled();
  });

  // Otherwise asking for a taken address would leave an earlier link working, and
  // trying that link would show whether the address is registered
  it.each([
    ['a free address', null],
    ['an address another account has', { id: 'u2' }],
  ])('cancels the earlier links for %s', async (_label, owner) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(user as never)
      .mockResolvedValue(owner as never);
    await requestEmailChange('u1', 'next@example.com', 'EN', user.passwordHash);
    expect(prisma.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });

  it('sends at most 5 change links per hour for one account', async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation(async ({ where }) =>
      where.id ? user as never : null);
    for (let i = 0; i < 7; i++) await requestEmailChange('u1', `n${i}@example.com`, 'EN', user.passwordHash);
    expect(sendEmailVerification).toHaveBeenCalledTimes(5);
  });
});

describe('verifyEmail', () => {
  const pending = {
    id: 'ps-1',
    email: 'demo@example.com',
    username: 'demo',
    passwordHash: 'hashed',
    displayName: 'Demo',
    expiresAt: new Date(Date.now() + HOUR_MS),
  };
  const change = {
    id: 'evt-1',
    userId: 'u1',
    email: 'new@example.com',
    usedAt: null,
    expiresAt: new Date(Date.now() + HOUR_MS),
    user,
  };

  describe('a sign-up link', () => {
    beforeEach(() => {
      vi.mocked(prisma.pendingSignup.findUnique).mockResolvedValue(pending as never);
      vi.mocked(prisma.user.create).mockResolvedValue(user as never);
    });

    it('creates the verified account with its three system lists', async () => {
      await expect(verifyEmail('raw')).resolves.toEqual({ purpose: 'signup' });
      expect(vi.mocked(prisma.pendingSignup.findUnique).mock.calls[0]?.[0].where).toEqual({
        tokenHash: sha256('raw'),
      });
      expect(vi.mocked(prisma.user.create).mock.calls[0]?.[0].data).toEqual({
        email: 'demo@example.com',
        username: 'demo',
        passwordHash: 'hashed',
        displayName: 'Demo',
        emailVerified: true,
      });
      const lists = vi.mocked(prisma.list.createMany).mock.calls[0]?.[0]?.data as Array<{
        type: string;
      }>;
      expect(lists.map((l) => l.type)).toEqual(['WATCHED', 'WATCHLIST', 'FAVORITES']);
    });

    it('drops the other sign-ups waiting for the same address', async () => {
      await verifyEmail('raw');
      expect(prisma.pendingSignup.deleteMany).toHaveBeenCalledWith({
        where: { email: 'demo@example.com' },
      });
    });

    it('refuses an expired link', async () => {
      vi.mocked(prisma.pendingSignup.findUnique).mockResolvedValue({
        ...pending,
        expiresAt: new Date(Date.now() - HOUR_MS),
      } as never);
      await expect(verifyEmail('raw')).rejects.toThrow(BadRequestError);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('creates one account when the link is opened in concurrent requests', async () => {
      // Only the first delete of the row finds it
      vi.mocked(prisma.pendingSignup.deleteMany)
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValue({ count: 0 });
      const results = await Promise.allSettled([verifyEmail('raw'), verifyEmail('raw')]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
    });

    it('asks for another username when it was taken meanwhile', async () => {
      vi.mocked(prisma.user.create).mockRejectedValueOnce(uniqueViolation('username'));
      await expect(verifyEmail('raw')).rejects.toThrow(ConflictError);
    });

    it('refuses the link when the address was registered meanwhile', async () => {
      vi.mocked(prisma.user.create).mockRejectedValueOnce(uniqueViolation('email'));
      await expect(verifyEmail('raw')).rejects.toThrow(BadRequestError);
    });
  });

  describe('an email change link', () => {
    it.each([
      ['an unknown token', null],
      ['a used token', { ...change, usedAt: new Date() }],
      ['an expired token', { ...change, expiresAt: new Date(Date.now() - HOUR_MS) }],
    ])('refuses %s', async (_label, found) => {
      vi.mocked(prisma.emailVerificationToken.findUnique).mockResolvedValue(found as never);
      await expect(verifyEmail('raw')).rejects.toThrow(BadRequestError);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('moves the account to its new address, warns the old one and cancels its reset links', async () => {
      vi.mocked(prisma.emailVerificationToken.findUnique).mockResolvedValue(change as never);
      await expect(verifyEmail('raw')).resolves.toEqual({ purpose: 'change' });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { email: 'new@example.com', emailVerified: true },
      });
      expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', usedAt: null },
        data: { usedAt: expect.any(Date) },
      });
      expect(sendEmailChangedNotice).toHaveBeenCalledWith('demo@example.com', 'TR');
    });

    it('does not change the address of a suspended account', async () => {
      vi.mocked(prisma.emailVerificationToken.findUnique).mockResolvedValue({
        ...change,
        user: { ...user, isSuspended: true },
      } as never);
      await expect(verifyEmail('raw')).rejects.toThrow(UnauthorizedError);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('accepts a link only once when it is opened in concurrent requests', async () => {
      vi.mocked(prisma.emailVerificationToken.findUnique).mockResolvedValue(change as never);
      vi.mocked(prisma.emailVerificationToken.updateMany)
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValue({ count: 0 });
      const results = await Promise.allSettled([verifyEmail('raw'), verifyEmail('raw')]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
    });

    it('refuses the link when another account took the address meanwhile', async () => {
      vi.mocked(prisma.emailVerificationToken.findUnique).mockResolvedValue(change as never);
      vi.mocked(prisma.user.update).mockRejectedValueOnce(uniqueViolation('email'));
      await expect(verifyEmail('raw')).rejects.toThrow(BadRequestError);
      expect(sendEmailChangedNotice).not.toHaveBeenCalled();
    });
  });
});

describe('login', () => {
  it('clears only expired tokens for the locked account', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(true);
    const start = Date.now();
    await login({ identifier: 'demo', password: 'x' }, IP);

    const cutoff = vi.mocked(prisma.refreshToken.deleteMany).mock.calls[0]?.[0]?.where?.expiresAt;
    expect(cutoff).toEqual({ lt: expect.any(Date) });
    const now = (cutoff as { lt: Date }).lt.getTime();
    expect(now).toBeGreaterThanOrEqual(start);
    expect(now).toBeLessThanOrEqual(Date.now());
    for (const table of [prisma.refreshToken, prisma.passwordResetToken, prisma.emailVerificationToken]) {
      expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(table.deleteMany));
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { userId: user.id, expiresAt: cutoff },
      });
    }
  });

  it('rejects a password changed while comparison was in progress', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, passwordHash: 'updated' } as never);
    vi.mocked(verifyPassword).mockResolvedValue(true);
    await expect(login({ identifier: 'demo', password: 'x' }, IP)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('kullanıcı bulunamazsa UnauthorizedError fırlatır', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    await expect(login({ identifier: 'yok', password: 'x' }, IP)).rejects.toThrow(
      UnauthorizedError,
    );
    // The password is still checked, so the response time does not reveal the account.
    expect(verifyPassword).toHaveBeenCalledWith('x', null);
  });

  it('reveals a suspension only to someone who knows the password', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue({ ...user, isSuspended: true } as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    await expect(login({ identifier: 'demo', password: 'x' }, IP)).rejects.toThrow(
      'Geçersiz kullanıcı adı veya şifre',
    );
    vi.mocked(verifyPassword).mockResolvedValue(true);
    await expect(login({ identifier: 'demo', password: 'x' }, IP)).rejects.toThrow(
      'Hesap askıya alınmış',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an existing account', user],
    ['an unknown account', null],
  ])('blocks %s after repeated wrong passwords', async (_label, found) => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(found as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    for (let i = 0; i < 5; i++) {
      await expect(login({ identifier: 'demo', password: 'x' }, IP)).rejects.toThrow(
        UnauthorizedError,
      );
    }
    await expect(login({ identifier: 'demo', password: 'x' }, IP)).rejects.toThrow(
      TooManyRequestsError,
    );
  });

  it('counts the email and the username of an account together', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    for (const identifier of ['demo', 'demo@example.com', 'demo', 'demo@example.com', 'demo']) {
      await expect(login({ identifier, password: 'x' }, IP)).rejects.toThrow(UnauthorizedError);
    }
    await expect(login({ identifier: 'demo@example.com', password: 'x' }, IP)).rejects.toThrow(
      TooManyRequestsError,
    );
  });

  it('logs a failed login without the typed name', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    await login({ identifier: 'MyPassw0rd!', password: 'x' }, IP).catch(() => undefined);
    expect(warn).toHaveBeenCalledWith({ userId: null, ip: IP }, 'Failed login');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('MyPassw0rd');
  });

  it('logs a login blocked by the attempt limit', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    for (let i = 0; i < 6; i++) {
      await login({ identifier: 'demo', password: 'x' }, IP).catch(() => undefined);
    }
    expect(warn).toHaveBeenCalledWith(
      { userId: 'u1', ip: IP },
      'Login blocked after too many wrong passwords',
    );
  });

  it('şifre yanlışsa UnauthorizedError fırlatır ve token üretmez', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    await expect(login({ identifier: 'demo', password: 'yanlis' }, IP)).rejects.toThrow(
      UnauthorizedError,
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('başarılı girişte geçerli token çifti ve şifre özeti içermeyen kullanıcı döner', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(true);

    const result = await login({ identifier: 'DEMO', password: 'dogru' }, IP);

    expect(vi.mocked(prisma.user.findFirst).mock.calls[0]?.[0]?.where).toEqual({
      OR: [{ email: 'demo' }, { username: 'demo' }],
    });
    expect(verifyAccessToken(result.accessToken)).toMatchObject({
      sub: 'u1',
      role: 'USER',
      ver: 0,
    });
    expect(result.user).not.toHaveProperty('passwordHash');
    // Kaydedilen refresh token kaydının kimliği token'daki jti ile aynıdır.
    const { jti } = verifyRefreshToken(result.refreshToken);
    const saved = vi.mocked(prisma.refreshToken.create).mock.calls[0]?.[0].data;
    expect(saved).toMatchObject({ id: jti, familyId: jti, userId: 'u1' });
    // Only a digest is stored: a leaked table must not contain usable sessions.
    expect(saved?.tokenHash).toBe(sha256(result.refreshToken));
    expect(JSON.stringify(saved)).not.toContain(result.refreshToken);
  });
  it('signs access tokens with the user tokenVersion', async () => {
    const bumped = { ...user, tokenVersion: 4 };
    vi.mocked(prisma.user.findFirst).mockResolvedValue(bumped as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(bumped as never);
    vi.mocked(verifyPassword).mockResolvedValue(true);

    const result = await login({ identifier: 'demo', password: 'dogru' }, IP);
    expect(verifyAccessToken(result.accessToken).ver).toBe(4);
  });
});

describe('refresh', () => {
  const token = signRefreshToken({ sub: 'u1', jti: 'jti-1' });
  const stored = {
    id: 'jti-1',
    tokenHash: sha256(token),
    familyId: 'family-1',
    revoked: false,
    rotatedAt: null,
    expiresAt: new Date(Date.now() + HOUR_MS),
  };

  it('imzası geçersiz token veritabanına bakılmadan reddedilir', async () => {
    await expect(refresh('bozuk-token')).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['kayıt yoksa', null],
    ['iptal edilmişse', { ...stored, revoked: true }],
    ['kayıtlı token farklıysa', { ...stored, tokenHash: sha256('baska') }],
    ['süresi dolmuşsa', { ...stored, expiresAt: new Date(Date.now() - HOUR_MS) }],
  ])('%s yeni token vermez', async (_label, record) => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(record as never);
    await expect(refresh(token)).rejects.toThrow('Refresh token geçersiz');
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('askıya alınmış kullanıcıya yeni token vermez', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(stored as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, isSuspended: true } as never);
    await expect(refresh(token)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('eski token iptal edilir ve farklı jti ile yeni token verilir (rotation)', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(stored as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);

    const result = await refresh(token);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.refreshToken.findUnique));
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.refreshToken.deleteMany));
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: user.id, expiresAt: { lt: expect.any(Date) } },
    });
    expect(prisma.passwordResetToken.deleteMany).not.toHaveBeenCalled();
    expect(prisma.emailVerificationToken.deleteMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledBefore(vi.mocked(prisma.refreshToken.create));

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'jti-1', revoked: false },
      data: { revoked: true, rotatedAt: expect.any(Date) },
    });
    // Every revocation comes first, or it would also revoke the token issued here
    const created = vi.mocked(prisma.refreshToken.create).mock.invocationCallOrder[0] ?? 0;
    const revocations = vi.mocked(prisma.refreshToken.updateMany).mock.invocationCallOrder;
    expect(Math.max(...revocations)).toBeLessThan(created);
    // A second live token from the grace period counts as rotated from now on
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revoked: false },
      data: { revoked: true, rotatedAt: expect.any(Date) },
    });
    expect(verifyRefreshToken(result.refreshToken).jti).not.toBe('jti-1');
    // The new token belongs to the same session.
    expect(vi.mocked(prisma.refreshToken.create).mock.calls[0]?.[0].data.familyId).toBe('family-1');
  });

  it('ends the whole session and logs a warning when a rotated token comes back after the grace period', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      ...stored,
      userId: 'u1',
      revoked: true,
      rotatedAt: new Date(Date.now() - HOUR_MS),
    } as never);
    await expect(refresh(token)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revoked: false },
      data: { revoked: true },
    });
    // An error inside the transaction would roll the revocation back
    await expect(vi.mocked(prisma.$transaction).mock.results[0]?.value).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      { userId: 'u1' },
      'Rotated refresh token reused, session revoked',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('issues a new token pair in the same family within the grace period when the family is live', async () => {
    const rotatedAt = new Date(Date.now() - 2_000);
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      ...stored,
      revoked: true,
      rotatedAt,
    } as never);
    vi.mocked(prisma.refreshToken.findFirst).mockResolvedValue({ id: 'live-jti' } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, tokenVersion: 2 } as never);

    const result = await refresh(token);

    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.refreshToken.findUnique));
    expect(prisma.refreshToken.findFirst).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revoked: false, expiresAt: { gt: expect.any(Date) } },
      select: { id: true },
    });
    // Must not extend rotatedAt or revoke the live token held by another tab
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(verifyAccessToken(result.accessToken)).toMatchObject({ sub: 'u1', ver: 2 });
    const saved = vi.mocked(prisma.refreshToken.create).mock.calls[0]?.[0].data;
    expect(saved?.familyId).toBe('family-1');
    expect(saved?.id).not.toBe('jti-1');
  });

  it('rejects a rotated token within the grace period when the family has no live token', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      ...stored,
      revoked: true,
      rotatedAt: new Date(Date.now() - 2_000),
    } as never);
    vi.mocked(prisma.refreshToken.findFirst).mockResolvedValue(null);

    await expect(refresh(token)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it.each([
    ['missing user', null],
    ['suspended user', { ...user, isSuspended: true }],
  ])('rejects a grace-period refresh for a %s', async (_label, found) => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      ...stored,
      revoked: true,
      rotatedAt: new Date(Date.now() - 2_000),
    } as never);
    vi.mocked(prisma.refreshToken.findFirst).mockResolvedValue({ id: 'live-jti' } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(found as never);

    await expect(refresh(token)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects a revoked token without rotatedAt without revoking the family or issuing tokens', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      ...stored,
      revoked: true,
      rotatedAt: null,
    } as never);
    await expect(refresh(token)).rejects.toThrow(UnauthorizedError);
    expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('accepts a token only once when it is sent in concurrent requests', async () => {
    // Every request reads the token before any of them has revoked it.
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(stored as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    let revoked = false;
    vi.mocked(prisma.refreshToken.updateMany).mockImplementation((async () => {
      const count = revoked ? 0 : 1;
      revoked = true;
      return { count };
    }) as never);

    const results = await Promise.allSettled([1, 2, 3, 4].map(() => refresh(token)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(UnauthorizedError);
    }
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
  });
});

describe('logout', () => {
  it('reports database errors instead of confirming a failed logout', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockRejectedValueOnce(new Error('unavailable'));
    await expect(logout(signRefreshToken({ sub: 'u1', jti: 'jti-9' }))).rejects.toThrow('unavailable');
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.refreshToken.findUnique));
  });

  it('geçersiz token ile hata fırlatmadan döner', async () => {
    await expect(logout('bozuk-token')).resolves.toBeUndefined();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  // A refresh that was still running when the user logged out may already have
  // rotated the token: its successor must end too.
  it('ends the whole session the token belongs to, including its rotated successors', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue({
      id: 'jti-9',
      familyId: 'family-1',
      tokenHash: sha256(signRefreshToken({ sub: 'u1', jti: 'jti-9' })),
    } as never);
    await logout(signRefreshToken({ sub: 'u1', jti: 'jti-9' }));
    expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({ where: { id: 'jti-9' } });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revoked: false },
      data: { revoked: true },
    });
    // Ordinary logout must not invalidate access tokens on other devices
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('does nothing for a token it has no record of', async () => {
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(null);
    await logout(signRefreshToken({ sub: 'u1', jti: 'jti-9' }));
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });
});

describe('requestPasswordReset', () => {
  it('rechecks the address under lock before issuing a link', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(user as never)
      .mockResolvedValueOnce({ ...user, email: 'new@example.com' } as never);
    await requestPasswordReset(user.email);
    expect(prisma.$queryRaw).toHaveBeenCalledWith(expect.any(Array), user.id);
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['kayıtlı olmayan e-posta', null],
    ['askıya alınmış hesap', { ...user, isSuspended: true }],
  ])('%s için sessizce döner ve e-posta göndermez', async (_label, found) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(found as never);
    await expect(requestPasswordReset('demo@example.com')).resolves.toBeUndefined();
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('eski talepleri geçersiz kılar, token özetini saklar ve düz token e-postayla gider', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);

    await requestPasswordReset('Demo@Example.com');

    expect(vi.mocked(prisma.user.findUnique).mock.calls[0]?.[0].where).toEqual({
      email: 'demo@example.com',
    });
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', usedAt: null } }),
    );
    const [to, resetUrl] = vi.mocked(sendPasswordResetEmail).mock.calls[0] ?? [];
    expect(to).toBe('demo@example.com');
    const rawToken = tokenFromLink(resetUrl ?? '');
    const saved = vi.mocked(prisma.passwordResetToken.create).mock.calls[0]?.[0].data;
    expect(saved?.tokenHash).toBe(sha256(rawToken));
    expect(saved?.tokenHash).not.toBe(rawToken);
  });

  it('sends at most 5 emails per hour to an account and keeps the last link valid', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    for (let i = 0; i < 8; i++) await requestPasswordReset('demo@example.com');
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(5);
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledTimes(5);
  });
});

describe('resetPassword', () => {
  const record = {
    id: 'prt-1',
    userId: 'u1',
    usedAt: null,
    expiresAt: new Date(Date.now() + HOUR_MS),
    user,
  };

  it.each([
    ['token bulunamazsa', null],
    ['token kullanılmışsa', { ...record, usedAt: new Date() }],
    ['token süresi dolmuşsa', { ...record, expiresAt: new Date(Date.now() - HOUR_MS) }],
  ])('%s BadRequestError fırlatır', async (_label, found) => {
    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue(found as never);
    await expect(resetPassword('raw', 'yeniSifre123', IP)).rejects.toThrow(BadRequestError);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('accepts a token only once when it is sent in concurrent requests', async () => {
    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue(record as never);
    vi.mocked(prisma.passwordResetToken.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValue({ count: 0 });
    const results = await Promise.allSettled(
      ['first-password', 'second-password'].map((p) => resetPassword('raw', p, IP)),
    );
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('lets a blocked owner log in again', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(user as never);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    const attempt = () => login({ identifier: 'demo', password: 'x' }, IP);
    for (let i = 0; i < 6; i++) await attempt().catch(() => undefined);
    await expect(attempt()).rejects.toThrow(TooManyRequestsError);

    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue(record as never);
    await resetPassword('raw', 'yeniSifre123', IP);
    vi.mocked(verifyPassword).mockResolvedValue(true);
    await expect(attempt()).resolves.toBeDefined();
  });

  it('askıya alınmış hesabın şifresini değiştirmez', async () => {
    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue({
      ...record,
      user: { ...user, isSuspended: true },
    } as never);
    await expect(resetPassword('raw', 'yeniSifre123', IP)).rejects.toThrow(UnauthorizedError);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('şifreyi günceller, token’ı kullanılmış sayar ve tüm oturumları düşürür', async () => {
    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue(record as never);

    await resetPassword('raw', 'yeniSifre123', IP);

    expect(vi.mocked(prisma.passwordResetToken.findUnique).mock.calls[0]?.[0].where).toEqual({
      tokenHash: sha256('raw'),
    });
    // The link went to the account's address, so the address is verified too
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { passwordHash: 'new-hash', emailVerified: true, tokenVersion: { increment: 1 } },
    });
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'prt-1', usedAt: null } }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revoked: false },
      data: { revoked: true },
    });
  });

  // Someone who knew the old password may have asked to move the account elsewhere
  it('cancels a pending email change', async () => {
    vi.mocked(prisma.passwordResetToken.findUnique).mockResolvedValue(record as never);
    await resetPassword('raw', 'yeniSifre123', IP);
    expect(prisma.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });
});
