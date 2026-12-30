import { beforeEach, describe, expect, it, vi } from 'vitest';

// No test here touches a real database; bcrypt is replaced because it is slow.
vi.mock('../../config/db.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    report: { updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    user: { count: vi.fn(), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    passwordResetToken: { updateMany: vi.fn() },
    refreshToken: { create: vi.fn(), updateMany: vi.fn() },
    emailVerificationToken: { updateMany: vi.fn() },
  },
}));
vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(async () => 'new-hash'),
  fitsBcrypt: () => true,
  verifyPassword: vi.fn(async (plain: string) => plain === 'correct-password'),
}));
vi.mock('../../config/redis.js', () => import('../../testing/fakeRedis.js'));
vi.mock('../auth/auth.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/auth.service.js')>()),
  requestEmailChange: vi.fn(),
}));
vi.mock('../../services/avatarFiles.service.js', () => ({
  removeAvatarFile: vi.fn(),
  removeAvatarFiles: vi.fn(),
}));
vi.mock('../../services/tmdb.service.js', () => ({}));
vi.mock('../reviews/reviews.service.js', () => ({ listReviewsByUser: vi.fn() }));
vi.mock('../notifications/notifications.service.js', () => ({ createNotification: vi.fn() }));

import { prisma } from '../../config/db.js';
import { listReviewsByUser } from '../reviews/reviews.service.js';
import { requestEmailChange } from '../auth/auth.service.js';
import { removeAvatarFile, removeAvatarFiles } from '../../services/avatarFiles.service.js';
import { store as redisStore } from '../../testing/fakeRedis.js';
import { BadRequestError, TooManyRequestsError, UnauthorizedError } from '../../utils/errors.js';
import { signAccessToken, verifyAccessToken, verifyRefreshToken } from '../../utils/jwt.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  changePassword,
  deleteMe,
  getReviews,
  setAvatar,
  updateMe,
  uploadedAvatarFile,
} from './users.service.js';
import { env } from '../../config/env.js';
import { updateMeSchema } from './users.validator.js';

const savedData = () => vi.mocked(prisma.user.update).mock.calls[0]?.[0].data;

const baseUser = {
  id: 'u1',
  email: 'me@example.com',
  username: 'me',
  passwordHash: 'hash',
  displayName: 'Me',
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
  updatedAt: new Date('2025-01-01'),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
  redisStore.clear();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(baseUser as never);
  vi.mocked(prisma.user.update).mockResolvedValue({ ...baseUser, tokenVersion: 1 } as never);
  vi.mocked(prisma.refreshToken.create).mockResolvedValue({} as never);
  vi.mocked(requestEmailChange).mockResolvedValue();
});

// Input goes through the schema, as in the route, so a field it drops is noticed.
const update = (body: unknown) => updateMe('u1', updateMeSchema.parse(body));

describe('updateMe', () => {
  it('rejects an email change without the current password', async () => {
    await expect(update({ email: 'attacker@example.com' })).rejects.toThrow(BadRequestError);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('rejects an email change with a wrong current password', async () => {
    await expect(
      update({ email: 'attacker@example.com', currentPassword: 'guess' }),
    ).rejects.toThrow('Mevcut şifre yanlış');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  // The address must prove it belongs to the user before it replaces the current one
  it('keeps the email and sends a confirmation link to the new one, in lower case', async () => {
    vi.mocked(prisma.user.update).mockResolvedValue({ id: 'u1', language: 'EN' } as never);
    await update({ email: 'New@Example.com', currentPassword: 'correct-password', bio: 'hi' });
    expect(savedData()).toEqual({ bio: 'hi' });
    expect(requestEmailChange).toHaveBeenCalledWith('u1', 'new@example.com', 'EN', 'hash');
  });

  it('answers without waiting for the confirmation email', async () => {
    vi.mocked(requestEmailChange).mockReturnValue(new Promise(() => undefined));
    await expect(
      update({ email: 'new@example.com', currentPassword: 'correct-password' }),
    ).resolves.toBeDefined();
  });

  it('sends nothing when the email stays the same', async () => {
    await update({ email: 'Me@Example.com', bio: 'hello' });
    expect(requestEmailChange).not.toHaveBeenCalled();
  });

  it('needs no password when the submitted email is the current one', async () => {
    await update({ email: 'Me@Example.com', bio: 'hello' });
    expect(savedData()).toEqual({ bio: 'hello' });
  });

  it('needs no password for other fields', async () => {
    await update({ language: 'EN' });
    expect(savedData()).toEqual({ language: 'EN' });
  });
});

describe('changePassword', () => {
  // Someone who knew the old password may have asked to move the account elsewhere
  it('cancels a pending email change', async () => {
    await changePassword('u1', 'correct-password', 'new-password');
    expect(prisma.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });

  it('increments tokenVersion, revokes old refresh tokens, and issues a fresh session in a new family', async () => {
    const oldToken = signAccessToken({ sub: 'u1', username: 'me', role: 'USER', ver: 0 });
    vi.mocked(prisma.user.update).mockResolvedValueOnce({ ...baseUser, tokenVersion: 1 } as never);

    const session = await changePassword('u1', 'correct-password', 'new-password');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { passwordHash: 'new-hash', tokenVersion: { increment: 1 } },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revoked: false },
      data: { revoked: true },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledBefore(
      vi.mocked(prisma.refreshToken.create),
    );
    expect(verifyAccessToken(session.accessToken)).toMatchObject({ sub: 'u1', ver: 1 });
    const { jti } = verifyRefreshToken(session.refreshToken);
    expect(vi.mocked(prisma.refreshToken.create).mock.calls[0]?.[0].data).toMatchObject({
      id: jti,
      familyId: jti,
      userId: 'u1',
    });

    // Old access token is refused while the newly issued access token is accepted
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'USER',
      isSuspended: false,
      tokenVersion: 1,
    } as never);
    const oldErr = await new Promise((resolve) =>
      void requireAuth({ headers: { authorization: `Bearer ${oldToken}` } } as never, {} as never, resolve),
    );
    expect(oldErr).toBeInstanceOf(UnauthorizedError);

    const newReq = { headers: { authorization: `Bearer ${session.accessToken}` } } as never;
    const newErr = await new Promise((resolve) => void requireAuth(newReq, {} as never, resolve));
    expect(newErr).toBeUndefined();
  });
});

describe('deleteMe', () => {
  it('rejects a wrong password and keeps the account', async () => {
    await expect(deleteMe('u1', 'guess')).rejects.toThrow('Mevcut şifre yanlış');
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('deletes the account with the correct password', async () => {
    await deleteMe('u1', 'correct-password');
    expect(prisma.report.updateMany).toHaveBeenCalledWith({
      where: {
        status: { in: ['PENDING', 'REVIEWED'] },
        OR: [
          { review: { userId: 'u1' } },
          { comment: { review: { userId: 'u1' } } },
          { comment: { userId: 'u1' } },
        ],
      },
      data: { status: 'RESOLVED', resolvedAt: expect.any(Date) },
    });
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } });
  });

  it('deletes the uploaded avatars too, so the photo does not stay public', async () => {
    await deleteMe('u1', 'correct-password');
    expect(removeAvatarFiles).toHaveBeenCalledWith('u1');
  });

  it('keeps the files of an account it did not delete', async () => {
    await deleteMe('u1', 'guess').catch(() => undefined);
    expect(removeAvatarFiles).not.toHaveBeenCalled();
  });
});

describe('avatar files', () => {
  const uploaded = (file: string) => `${env.APP_URL}/uploads/avatars/${file}`;
  const currentAvatar = (url: string | null) =>
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'u1', avatarUrl: url } as never);
  // The file to delete is the one in use before the update, not after it
  const readBeforeUpdate = () =>
    vi.mocked(prisma.user.findUnique).mock.invocationCallOrder[0]! <
    vi.mocked(prisma.user.update).mock.invocationCallOrder[0]!;

  it('deletes the upload a new one replaces', async () => {
    currentAvatar(uploaded('u1-1.jpg'));
    await setAvatar('u1', 'u1-2.png');
    expect(savedData()).toEqual({ avatarUrl: uploaded('u1-2.png') });
    expect(removeAvatarFile).toHaveBeenCalledTimes(1);
    expect(removeAvatarFile).toHaveBeenCalledWith('u1', 'u1-1.jpg');
    expect(readBeforeUpdate()).toBe(true);
  });

  it('deletes nothing else, so a parallel upload keeps its file', async () => {
    currentAvatar('https://image.example.com/me.png');
    await setAvatar('u1', 'u1-2.png');
    expect(removeAvatarFile).not.toHaveBeenCalled();
    expect(removeAvatarFiles).not.toHaveBeenCalled();
  });

  it('deletes the new upload when it cannot be saved', async () => {
    currentAvatar(uploaded('u1-1.jpg'));
    vi.mocked(prisma.user.update).mockRejectedValueOnce(new Error('db down'));
    await expect(setAvatar('u1', 'u1-2.png')).rejects.toThrow('db down');
    expect(removeAvatarFile).toHaveBeenCalledTimes(1);
    expect(removeAvatarFile).toHaveBeenCalledWith('u1', 'u1-2.png');
  });

  it('deletes the new upload when the current avatar cannot be read', async () => {
    vi.mocked(prisma.user.findUnique).mockRejectedValueOnce(new Error('db down'));
    await expect(setAvatar('u1', 'u1-2.png')).rejects.toThrow('db down');
    expect(removeAvatarFile).toHaveBeenCalledWith('u1', 'u1-2.png');
  });

  it('deletes the upload when the avatar becomes an outside URL', async () => {
    currentAvatar(uploaded('u1-1.jpg'));
    vi.mocked(prisma.user.update).mockResolvedValue({
      id: 'u1',
      avatarUrl: 'https://image.example.com/me.png',
    } as never);
    await update({ avatarUrl: 'https://image.example.com/me.png' });
    expect(removeAvatarFile).toHaveBeenCalledWith('u1', 'u1-1.jpg');
    expect(readBeforeUpdate()).toBe(true);
  });

  it('keeps the upload when the same file comes back with a query string', async () => {
    currentAvatar(uploaded('u1-1.jpg'));
    vi.mocked(prisma.user.update).mockResolvedValue({
      id: 'u1',
      avatarUrl: `${uploaded('u1-1.jpg')}?v=2`,
    } as never);
    await update({ avatarUrl: `${uploaded('u1-1.jpg')}?v=2` });
    expect(removeAvatarFile).not.toHaveBeenCalled();
  });

  it('leaves the files alone when the avatar is not part of the change', async () => {
    currentAvatar(uploaded('u1-1.jpg'));
    await update({ bio: 'hello' });
    expect(removeAvatarFile).not.toHaveBeenCalled();
  });
});

describe('uploadedAvatarFile', () => {
  const base = `${env.APP_URL}/uploads/avatars/`;

  it.each([
    [`${base}u1-1.jpg`, 'u1-1.jpg'],
    [`${base}u1-1.jpg?v=2#x`, 'u1-1.jpg'],
    [`${base}u1%2D1.jpg`, 'u1-1.jpg'],
  ])('finds the file of %s', (url, file) => {
    expect(uploadedAvatarFile(url)).toBe(file);
  });

  it.each([
    null,
    'not a url',
    'https://image.example.com/uploads/avatars/u1-1.jpg',
    `${env.APP_URL}/uploads/other/u1-1.jpg`,
    `${base}nested/u1-1.jpg`,
    `${base}..%2Fsecret`,
    `${base}%E0%A4%A`,
    base,
  ])('finds no upload in %s', (url) => {
    expect(uploadedAvatarFile(url)).toBeUndefined();
  });
});

it('limits password guesses across every endpoint that asks for it', async () => {
  const guesses = [
    () => changePassword('u1', 'guess', 'new-password'),
    () => deleteMe('u1', 'guess'),
    () => update({ email: 'attacker@example.com', currentPassword: 'guess' }),
  ];
  for (let i = 0; i < 5; i++) {
    await expect(guesses[i % 3]!()).rejects.toThrow(BadRequestError);
  }
  for (const guess of guesses) await expect(guess()).rejects.toThrow(TooManyRequestsError);
});

it('invalidates reset links together with the password change', async () => {
  await changePassword('u1', 'correct-password', 'new-password');
  expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
    where: { userId: 'u1', usedAt: null },
    data: { usedAt: expect.any(Date) },
  });
  expect(prisma.$transaction).toHaveBeenCalledOnce();
});

it('protects the last active administrator from self-deletion', async () => {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    role: 'ADMIN', isSuspended: false, passwordHash: 'hash',
  } as never);
  vi.mocked(prisma.user.count).mockResolvedValue(1);
  await expect(deleteMe('u1', 'correct-password')).rejects.toThrow(BadRequestError);
  expect(prisma.user.delete).not.toHaveBeenCalled();
});

it('clears explicit empty profile fields without touching omitted fields', async () => {
  await update({ location: '', bio: '' });
  expect(savedData()).toStrictEqual({ location: null, bio: null });
});

it('passes the viewer and page to the review list', async () => {
  await getReviews('alice', 10, 'viewer', 3);
  expect(listReviewsByUser).toHaveBeenCalledWith('u1', 10, 'viewer', 3);
});
