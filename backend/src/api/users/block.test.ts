import { beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '../../config/db.js';
import { ForbiddenError } from '../../utils/errors.js';
import { blockUser, followUser } from './users.service.js';

vi.mock('../../config/db.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ id: 'target' })) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    block: { createMany: vi.fn(), findFirst: vi.fn() },
    follow: { createMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  },
}));
vi.mock('../notifications/notifications.service.js', () => ({ createNotification: vi.fn() }));
vi.mock('../../config/redis.js', () => import('../../testing/fakeRedis.js'));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
});

it('locks both accounts before deciding whether a follow is allowed', async () => {
  vi.mocked(prisma.block.findFirst).mockResolvedValueOnce({ id: 'block' } as never);
  await expect(followUser('viewer', 'name')).rejects.toThrow(ForbiddenError);
  expect(prisma.$queryRaw).toHaveBeenCalledWith(expect.anything(), 'viewer', 'target');
  expect(prisma.$queryRaw).toHaveBeenCalledBefore(prisma.block.findFirst);
  expect(prisma.follow.createMany).not.toHaveBeenCalled();
});

it('removes follows in both directions even if the block already exists', async () => {
  vi.mocked(prisma.block.createMany).mockResolvedValueOnce({ count: 0 });
  await expect(blockUser('viewer', 'name')).resolves.toEqual({ blocked: true });
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(prisma.$queryRaw).toHaveBeenCalledBefore(prisma.block.createMany);
  expect(prisma.follow.deleteMany).toHaveBeenCalledWith({
    where: {
      OR: [
        { followerId: 'viewer', followingId: 'target' },
        { followerId: 'target', followingId: 'viewer' },
      ],
    },
  });
});
