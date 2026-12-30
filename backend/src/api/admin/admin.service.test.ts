import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// prisma tamamen sahtelenir: testler veritabanına bağlanmaz.
vi.mock('../../config/db.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    report: { updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(),
    user: {
      findUnique: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    refreshToken: { updateMany: vi.fn() },
    content: { findUnique: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock('../../services/avatarFiles.service.js', () => ({ removeAvatarFiles: vi.fn() }));

vi.mock('../../utils/logger.js', () => ({ logger: { error: vi.fn() } }));

import { logger } from '../../utils/logger.js';
import { prisma } from '../../config/db.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { removeAvatarFiles } from '../../services/avatarFiles.service.js';
import {
  bulkDeleteContent,
  bulkSetUsersSuspended,
  deleteContent,
  deleteUser,
  setUserSuspended,
  updateReport,
} from './admin.service.js';

const mocked = {
  findUnique: vi.mocked(prisma.user.findUnique),
  count: vi.mocked(prisma.user.count),
  update: vi.mocked(prisma.user.update),
  updateMany: vi.mocked(prisma.user.updateMany),
  auditCreate: vi.mocked(prisma.auditLog.create),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
  mocked.update.mockResolvedValue({} as never);
  mocked.updateMany.mockResolvedValue({ count: 0 } as never);
  vi.mocked(prisma.refreshToken.updateMany).mockResolvedValue({ count: 0 });
  vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
  mocked.auditCreate.mockResolvedValue({} as never);
});

describe('setUserSuspended', () => {
  it('adminin kendini askıya almasını engeller', async () => {
    await expect(setUserSuspended('a1', 'a1', true)).rejects.toThrow(BadRequestError);
  });

  it('kullanıcı yoksa 404 fırlatır', async () => {
    mocked.findUnique.mockResolvedValue(null as never);
    await expect(setUserSuspended('a1', 'u1', true)).rejects.toThrow(NotFoundError);
  });

  it('son aktif adminin askıya alınmasını engeller', async () => {
    mocked.findUnique.mockResolvedValueOnce({ role: 'ADMIN', isSuspended: false } as never);
    mocked.count.mockResolvedValue(1 as never); // tek aktif admin
    await expect(setUserSuspended('a1', 'a2', true)).rejects.toThrow(BadRequestError);
    expect(mocked.update).not.toHaveBeenCalled();
  });

  it('başka aktif admin varsa admini askıya alabilir', async () => {
    mocked.findUnique.mockResolvedValueOnce({ role: 'ADMIN' } as never);
    mocked.count.mockResolvedValue(2 as never);
    const result = await setUserSuspended('a1', 'a2', true);
    expect(result).toEqual({ ok: true });
    expect(mocked.update).toHaveBeenCalledWith({
      where: { id: 'a2' },
      data: { isSuspended: true, tokenVersion: { increment: 1 } },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'a2', revoked: false },
      data: { revoked: true },
    });
  });

  it('normal kullanıcıyı askıya alır ve denetim kaydı yazar', async () => {
    mocked.findUnique.mockResolvedValueOnce({ role: 'USER' } as never);
    await setUserSuspended('a1', 'u1', true);
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(mocked.update);
    expect(mocked.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { isSuspended: true, tokenVersion: { increment: 1 } },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revoked: false },
      data: { revoked: true },
    });
    expect(mocked.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'USER_SUSPENDED', targetId: 'u1' }),
      }),
    );
  });

  it('revokes nothing and keeps tokenVersion when unsuspending', async () => {
    mocked.findUnique.mockResolvedValueOnce({ role: 'USER', isSuspended: true } as never);
    await setUserSuspended('a1', 'u1', false);
    expect(mocked.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { isSuspended: false },
    });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(mocked.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'USER_UNSUSPENDED', targetId: 'u1' }),
      }),
    );
  });
});

describe('bulkSetUsersSuspended', () => {
  it('adminin kendi id\'sini hedeflerden çıkarır', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'u1' }]);
    mocked.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await bulkSetUsersSuspended('a1', ['a1', 'u1'], true);
    expect(result).toEqual({ updated: 1 });
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(mocked.updateMany);
    const arg = mocked.updateMany.mock.calls[0]?.[0];
    expect(arg?.where?.id).toEqual({ in: ['u1'] });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u1'] }, revoked: false },
      data: { revoked: true },
    });
  });

  it('askıya alma yönünde yalnızca USER rolündekileri günceller', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }]);
    mocked.updateMany.mockResolvedValue({ count: 2 } as never);
    await bulkSetUsersSuspended('a1', ['u1', 'u2'], true);
    const sql = vi.mocked(prisma.$queryRaw).mock.calls[0]?.[0]?.toString() ?? '';
    expect(sql).toContain('ORDER BY id FOR NO KEY UPDATE');
    const arg = mocked.updateMany.mock.calls[0]?.[0];
    expect(arg?.where?.role).toBe('USER');
    expect(arg?.data).toEqual({ isSuspended: true, tokenVersion: { increment: 1 } });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u1', 'u2'] }, revoked: false },
      data: { revoked: true },
    });
  });

  it('leaves admin sessions untouched during bulk suspension', async () => {
    // Only u1 is a USER; a1 is the acting admin and a2 is another ADMIN skipped by the query
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'u1' }]);
    mocked.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await bulkSetUsersSuspended('a1', ['a1', 'a2', 'u1'], true);
    expect(result).toEqual({ updated: 1 });
    expect(mocked.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] }, role: 'USER' },
      data: { isSuspended: true, tokenVersion: { increment: 1 } },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u1'] }, revoked: false },
      data: { revoked: true },
    });
    expect(mocked.auditCreate).toHaveBeenCalledWith({
      data: {
        adminId: 'a1',
        action: 'USERS_BULK_SUSPENDED',
        targetType: 'user',
        targetId: 'bulk',
        metadata: { ids: ['a2', 'u1'], count: 1 },
      },
    });
  });

  it('does not touch users or tokens when every remaining target is an admin', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    const result = await bulkSetUsersSuspended('a1', ['a2'], true);
    expect(result).toEqual({ updated: 0 });
    expect(mocked.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(mocked.auditCreate).toHaveBeenCalledWith({
      data: {
        adminId: 'a1',
        action: 'USERS_BULK_SUSPENDED',
        targetType: 'user',
        targetId: 'bulk',
        metadata: { ids: ['a2'], count: 0 },
      },
    });
  });

  it('askıyı kaldırma yönünde rol filtresi uygulamaz ve oturumları değiştirmez', async () => {
    mocked.updateMany.mockResolvedValue({ count: 2 } as never);
    const result = await bulkSetUsersSuspended('a1', ['u1', 'u2'], false);
    expect(result).toEqual({ updated: 2 });
    const arg = mocked.updateMany.mock.calls[0]?.[0];
    expect(arg?.where?.role).toBeUndefined();
    expect(arg?.data).toEqual({ isSuspended: false });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('hedef kalmazsa hiç sorgu atmaz', async () => {
    const result = await bulkSetUsersSuspended('a1', ['a1'], true);
    expect(result).toEqual({ updated: 0 });
    expect(mocked.updateMany).not.toHaveBeenCalled();
  });
});

describe('deleteUser', () => {
  it('deletes the uploaded avatars of the account too', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ username: 'demo', role: 'USER' } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(2);
    await deleteUser('admin-1', 'u1');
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
    expect(removeAvatarFiles).toHaveBeenCalledWith('u1');
  });
});

it('locks active administrators before deciding whether the last one can be demoted', async () => {
  const { updateUserRole } = await import('./admin.service.js');
  mocked.findUnique.mockResolvedValueOnce({ role: 'ADMIN', isSuspended: false } as never);
  mocked.count.mockResolvedValueOnce(1);
  await expect(updateUserRole('a1', 'a1', 'USER')).rejects.toThrow(BadRequestError);
  expect(prisma.$queryRaw).toHaveBeenCalledBefore(mocked.count);
  expect(mocked.update).not.toHaveBeenCalled();
});

it.each([false, true])('resolves reports before content deletion (bulk: %s)', async (bulk) => {
  vi.mocked(prisma.content.findUnique).mockResolvedValue({ title: 'Film' } as never);
  vi.mocked(prisma.content.deleteMany).mockResolvedValue({ count: 2 });
  const ids = ['a', 'b'];
  const review = { contentId: bulk ? { in: ids } : 'a' };
  if (bulk) {
    await expect(bulkDeleteContent('admin', ids)).resolves.toEqual({ deleted: 2 });
  } else {
    await deleteContent('admin', 'a');
  }
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(prisma.report.updateMany).toHaveBeenCalledWith({
    where: {
      status: { in: ['PENDING', 'REVIEWED'] },
      OR: [{ review }, { comment: { review } }],
    },
    data: { status: 'RESOLVED', resolvedAt: expect.any(Date) },
  });
  const remove = bulk ? prisma.content.deleteMany : prisma.content.delete;
  expect(prisma.report.updateMany).toHaveBeenCalledBefore(remove);
});

it('logs a failed audit without failing the deletion', async () => {
  vi.mocked(prisma.content.findUnique).mockResolvedValue({ title: 'Film' } as never);
  const err = new Error('audit unavailable');
  mocked.auditCreate.mockRejectedValueOnce(err);
  await expect(deleteContent('admin', 'a')).resolves.toEqual({ ok: true });
  expect(logger.error).toHaveBeenCalledWith(
    { action: 'CONTENT_DELETED', targetType: 'content', targetId: 'a', err },
    expect.any(String),
  );
});

it.each(['PENDING', 'REVIEWED'] as const)('rejects a conflicting reopen to %s', async (status) => {
  vi.mocked(prisma.report.findUnique).mockResolvedValue({ id: 'a' } as never);
  vi.mocked(prisma.report.update).mockRejectedValueOnce(
    new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5' }),
  );
  await expect(updateReport('admin', 'a', status)).rejects.toThrow(ConflictError);
  expect(mocked.auditCreate).not.toHaveBeenCalled();
});
