import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// prisma tamamen sahtelenir: testler veritabanına bağlanmaz.
vi.mock('../../config/db.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    auditLog: { create: vi.fn() },
    reviewLike: { deleteMany: vi.fn(), createMany: vi.fn(), count: vi.fn() },
    review: { findMany: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    reviewComment: { update: vi.fn(), create: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    block: { findFirst: vi.fn() },
    notification: { create: vi.fn() },
    user: { findMany: vi.fn() },
    report: { create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  },
}));

import { prisma } from '../../config/db.js';
import { ConflictError, ForbiddenError } from '../../utils/errors.js';
import {
  createComment,
  deleteComment,
  deleteReview,
  listReviewsByUser,
  reportComment,
  reportReview,
  toggleLike,
  updateComment,
} from './reviews.service.js';

const mocked = {
  reviewFindUnique: vi.mocked(prisma.review.findUnique),
  reviewDelete: vi.mocked(prisma.review.delete),
  commentCreate: vi.mocked(prisma.reviewComment.create),
  commentFindUnique: vi.mocked(prisma.reviewComment.findUnique),
  commentDelete: vi.mocked(prisma.reviewComment.delete),
  blockFindFirst: vi.mocked(prisma.block.findFirst),
  reportUpdateMany: vi.mocked(prisma.report.updateMany),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
  mocked.blockFindFirst.mockResolvedValue(null as never);
  mocked.commentCreate.mockResolvedValue({ id: 'c1', body: 'yorum' } as never);
  mocked.reviewDelete.mockResolvedValue({} as never);
  mocked.commentDelete.mockResolvedValue({} as never);
  mocked.reportUpdateMany.mockResolvedValue({ count: 0 } as never);
  vi.mocked(prisma.notification.create).mockResolvedValue({} as never);
});

describe('createComment', () => {
  it('inceleme sahibi ile yorumcu arasında engelleme varsa yorumu reddeder', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ id: 'r1', userId: 'owner' } as never);
    mocked.blockFindFirst.mockResolvedValueOnce({ id: 'b1' } as never);
    await expect(createComment('commenter', 'r1', { body: 'selam' })).rejects.toThrow(
      ForbiddenError,
    );
    expect(mocked.commentCreate).not.toHaveBeenCalled();
  });

  it('kendi incelemesine yorum yaparken engel kontrolü yapmaz', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ id: 'r1', userId: 'u1' } as never);
    await createComment('u1', 'r1', { body: 'not' });
    expect(mocked.blockFindFirst).not.toHaveBeenCalled();
    expect(mocked.commentCreate).toHaveBeenCalledTimes(1);
  });

  it('engel yoksa yorumu oluşturur ve inceleme sahibine bildirim üretir', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ id: 'r1', userId: 'owner' } as never);
    await createComment('commenter', 'r1', { body: 'güzel inceleme' });
    expect(mocked.commentCreate).toHaveBeenCalledTimes(1);
    expect(prisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ recipientId: 'owner', type: 'REVIEW_COMMENT' }),
      }),
    );
  });
});

describe('deleteReview', () => {
  it('silmeden önce açık raporları çözüldü olarak işaretler', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ id: 'r1', userId: 'u1' } as never);
    await deleteReview('u1', 'USER', 'r1');
    expect(mocked.reportUpdateMany).toHaveBeenCalledWith({
      where: {
        OR: [{ review: { id: 'r1' } }, { comment: { review: { id: 'r1' } } }],
        status: { in: ['PENDING', 'REVIEWED'] },
      },
      data: { status: 'RESOLVED', resolvedAt: expect.any(Date) },
    });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(mocked.reviewDelete).toHaveBeenCalledWith({ where: { id: 'r1' } });
  });
});

describe('deleteComment', () => {
  it('silmeden önce açık raporları çözüldü olarak işaretler', async () => {
    mocked.commentFindUnique.mockResolvedValue({ id: 'c1', userId: 'u1' } as never);
    await deleteComment('u1', 'USER', 'c1');
    expect(mocked.reportUpdateMany).toHaveBeenCalledWith({
      where: { OR: [{ comment: { id: 'c1' } }], status: { in: ['PENDING', 'REVIEWED'] } },
      data: { status: 'RESOLVED', resolvedAt: expect.any(Date) },
    });
    expect(mocked.commentDelete).toHaveBeenCalledWith({ where: { id: 'c1' } });
  });
});

describe('updateComment', () => {
  it('checks both directions of a block before editing an old comment', async () => {
    mocked.commentFindUnique.mockResolvedValue({ userId: 'writer', review: { userId: 'owner' } } as never);
    mocked.blockFindFirst.mockResolvedValueOnce({ id: 'block' } as never);
    await expect(updateComment('writer', 'c', { body: 'changed' })).rejects.toThrow(ForbiddenError);
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(mocked.blockFindFirst);
    expect(mocked.blockFindFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { blockerId: 'writer', blockedId: 'owner' },
          { blockerId: 'owner', blockedId: 'writer' },
        ],
      },
      select: { id: true },
    });
    expect(prisma.reviewComment.update).not.toHaveBeenCalled();
  });
});

describe('moderation', () => {
  it('audits admin deletions through the normal review and comment routes', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ userId: 'writer' } as never);
    mocked.commentFindUnique.mockResolvedValue({ userId: 'writer' } as never);
    await deleteReview('admin', 'ADMIN', 'r');
    await deleteComment('admin', 'ADMIN', 'c');
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: { adminId: 'admin', action: 'REVIEW_DELETED', targetType: 'review', targetId: 'r' },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: { adminId: 'admin', action: 'COMMENT_DELETED', targetType: 'comment', targetId: 'c' },
    });
  });

  it('rejects a normal user deleting content owned by someone else', async () => {
    mocked.reviewFindUnique.mockResolvedValue({ userId: 'writer' } as never);
    mocked.commentFindUnique.mockResolvedValue({ userId: 'writer' } as never);
    await expect(deleteReview('other', 'USER', 'r')).rejects.toThrow(ForbiddenError);
    await expect(deleteComment('other', 'USER', 'c')).rejects.toThrow(ForbiddenError);
    expect(mocked.reviewDelete).not.toHaveBeenCalled();
    expect(mocked.commentDelete).not.toHaveBeenCalled();
  });
});

it.each([reportReview, reportComment])('maps a concurrent report to a conflict (%s)', async (report) => {
  mocked.reviewFindUnique.mockResolvedValue({ id: 'r' } as never);
  mocked.commentFindUnique.mockResolvedValue({ id: 'c' } as never);
  vi.mocked(prisma.report.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.report.create).mockRejectedValueOnce(
    new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5' }),
  );
  await expect(report('user', 'target', { reason: 'spam' })).rejects.toThrow(ConflictError);
});

it.each([
  { removed: 1, added: 0, liked: false },
  { removed: 0, added: 1, liked: true },
  { removed: 0, added: 0, liked: true },
])('toggles a like with $removed removed and $added added', async ({ removed, added, liked }) => {
  mocked.reviewFindUnique.mockResolvedValue({ userId: 'owner' } as never);
  vi.mocked(prisma.reviewLike.deleteMany).mockResolvedValue({ count: removed });
  vi.mocked(prisma.reviewLike.createMany).mockResolvedValue({ count: added });
  vi.mocked(prisma.reviewLike.count).mockResolvedValue(7);
  await expect(toggleLike('u', 'r')).resolves.toEqual({ liked, likeCount: 7 });
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  const pair = { userId: 'u', reviewId: 'r' };
  expect(prisma.reviewLike.deleteMany).toHaveBeenCalledWith({ where: pair });
  if (removed) expect(prisma.reviewLike.createMany).not.toHaveBeenCalled();
  else expect(prisma.reviewLike.createMany).toHaveBeenCalledWith({ data: [pair], skipDuplicates: true });
  expect(prisma.notification.create).toHaveBeenCalledTimes(added);
});

it('returns a plain review array with a stable page order', async () => {
  vi.mocked(prisma.review.findMany).mockResolvedValue([]);
  await expect(listReviewsByUser('u', 10, undefined, 3)).resolves.toEqual([]);
  expect(prisma.review.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId: 'u' },
    skip: 20,
    take: 10,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  }));
});
