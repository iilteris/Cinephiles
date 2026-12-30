import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

// No test here touches a real database.
vi.mock('../../config/db.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    list: { findUnique: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    listLike: { deleteMany: vi.fn(), createMany: vi.fn(), count: vi.fn() },
    listItem: {
      findMany: vi.fn(),
      aggregate: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));
vi.mock('../content/content.service.js', () => ({ getDetail: vi.fn() }));
vi.mock('../notifications/notifications.service.js', () => ({ createNotification: vi.fn() }));

import { prisma } from '../../config/db.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { getDetail } from '../content/content.service.js';
import { createNotification } from '../notifications/notifications.service.js';
import { reorderItemsSchema } from './lists.validator.js';
import { popularHandler } from './lists.controller.js';
import {
  addItem,
  getListDetail,
  getUserLists,
  removeItem,
  reorderListItems,
  toggleListLike,
} from './lists.service.js';

type Row = { id: string; listId: string; position: number };
let rows: Row[];

beforeEach(() => {
  vi.clearAllMocks();
  rows = [
    { id: 'mine-1', listId: 'my-list', position: 0 },
    { id: 'mine-2', listId: 'my-list', position: 1 },
    { id: 'victim-1', listId: 'victim-list', position: 0 },
  ];
  vi.mocked(prisma.list.findUnique).mockResolvedValue({ userId: 'me' } as never);
  vi.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: 'my-list' }]);
  vi.mocked(prisma.listItem.findMany).mockImplementation((async () =>
    rows.filter((row) => row.listId === 'my-list')) as never);
  // Stands in for the UPDATE: changes only rows of the given list and returns their number.
  vi.mocked(prisma.$executeRaw).mockImplementation((async (
    _sql: TemplateStringsArray,
    ids: string[],
    positions: number[],
    listId: string,
  ) => {
    const matching = rows.filter((row) => row.listId === listId && ids.includes(row.id));
    for (const row of matching) row.position = positions[ids.indexOf(row.id)] ?? row.position;
    return matching.length;
  }) as never);
});

const positionOf = (id: string) => rows.find((r) => r.id === id)?.position;

const itemOrder = [{ position: 'asc' }, { addedAt: 'asc' }, { id: 'asc' }];

describe('reorderListItems', () => {
  it('updates the positions of items in the list', async () => {
    const result = await reorderListItems('me', 'my-list', {
      items: [
        { id: 'mine-1', position: 1 },
        { id: 'mine-2', position: 0 },
      ],
    });
    expect(result.items).toHaveLength(2);
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.$executeRaw));
    expect(vi.mocked(prisma.$executeRaw).mock.calls[0]?.[0].toString()).toContain('item."listId" =');
    expect(prisma.listItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { listId: 'my-list', id: { in: ['mine-1', 'mine-2'] } },
      orderBy: itemOrder,
    }));
    expect(positionOf('mine-1')).toBe(1);
    expect(positionOf('mine-2')).toBe(0);
  });

  it("rejects an item of another user's list and leaves it unchanged", async () => {
    await expect(
      reorderListItems('me', 'my-list', { items: [{ id: 'victim-1', position: 99 }] }),
    ).rejects.toThrow(NotFoundError);
    expect(positionOf('victim-1')).toBe(0);
  });

  it('rejects a user who does not own the list', async () => {
    await expect(
      reorderListItems('someone-else', 'my-list', { items: [{ id: 'mine-1', position: 5 }] }),
    ).rejects.toThrow(ForbiddenError);
    expect(positionOf('mine-1')).toBe(0);
  });

  it('passes other database errors through', async () => {
    const dbError = new Error('connection lost');
    vi.mocked(prisma.$transaction).mockRejectedValue(dbError);
    await expect(
      reorderListItems('me', 'my-list', { items: [{ id: 'mine-1', position: 5 }] }),
    ).rejects.toBe(dbError);
  });
});

it('accepts up to 10000 distinct item ids', () => {
  const items = Array.from({ length: 10_001 }, (_, position) => ({
    id: `00000000-0000-4000-8000-${String(position).padStart(12, '0')}`,
    position,
  }));
  expect(reorderItemsSchema.safeParse({ items: items.slice(1) }).success).toBe(true);
  expect(reorderItemsSchema.safeParse({ items }).success).toBe(false);
  expect(reorderItemsSchema.safeParse({ items: [{ ...items[0], position: 2 ** 31 }] }).success)
    .toBe(false);
  expect(reorderItemsSchema.safeParse({ items: [items[0], { ...items[0], position: 1 }] }).success)
    .toBe(false);
});

describe('addItem', () => {
  const input = { type: 'movie', tmdbId: 10, language: 'tr-TR' } as const;

  beforeEach(() => {
    vi.mocked(getDetail).mockResolvedValue({ contentId: 'content' } as never);
  });

  it.each([[null, 0], [4, 5]])('appends after maximum %s under the list lock', async (max, position) => {
    vi.mocked(prisma.listItem.aggregate).mockResolvedValue({ _max: { position: max } } as never);
    await addItem('me', 'my-list', input);
    expect(getDetail).toHaveBeenCalledBefore(vi.mocked(prisma.$transaction));
    expect(prisma.$queryRaw).toHaveBeenCalledWith(expect.any(Array), 'my-list');
    expect(vi.mocked(prisma.$queryRaw).mock.calls[0]?.[0].toString()).toContain('FOR NO KEY UPDATE');
    expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.listItem.aggregate));
    expect(prisma.listItem.aggregate).toHaveBeenCalledWith({
      where: { listId: 'my-list' },
      _max: { position: true },
    });
    expect(prisma.listItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { listId: 'my-list', contentId: 'content', position, note: null },
    }));
  });

  it('keeps duplicate content a conflict', async () => {
    vi.mocked(prisma.listItem.aggregate).mockResolvedValue({ _max: { position: 1 } } as never);
    vi.mocked(prisma.listItem.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }),
    );
    await expect(addItem('me', 'my-list', input)).rejects.toThrow(ConflictError);
  });

  it('rejects a list deleted during the detail request', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    await expect(addItem('me', 'my-list', input)).rejects.toThrow(NotFoundError);
    expect(prisma.listItem.create).not.toHaveBeenCalled();
  });
});

it('locks before removal and rejects items outside the list', async () => {
  vi.mocked(prisma.listItem.deleteMany).mockResolvedValue({ count: 0 });
  await expect(removeItem('me', 'my-list', 'victim-1')).rejects.toThrow(NotFoundError);
  expect(prisma.$queryRaw).toHaveBeenCalledBefore(vi.mocked(prisma.listItem.deleteMany));
  expect(prisma.listItem.deleteMany).toHaveBeenCalledWith({
    where: { id: 'victim-1', listId: 'my-list' },
  });
});

it('pages popular lists with stable ties and returns an array', async () => {
  vi.mocked(prisma.list.findMany).mockResolvedValue([]);
  const json = vi.fn();
  await popularHandler({ query: { limit: 5, page: 3 } } as never, { json } as never, vi.fn());
  expect(json).toHaveBeenCalledWith([]);
  expect(vi.mocked(prisma.list.findMany).mock.calls[0]?.[0]).toMatchObject({
    skip: 10,
    take: 5,
    orderBy: [{ likes: { _count: 'desc' } }, { createdAt: 'desc' }, { id: 'desc' }],
    include: { items: { orderBy: itemOrder } },
  });
});

it('uses the same tie breakers for detail and profile previews', async () => {
  vi.mocked(prisma.list.findUnique).mockResolvedValue({ _count: { likes: 0 } } as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'me' } as never);
  vi.mocked(prisma.list.findMany).mockResolvedValue([]);
  await getListDetail('my-list');
  await getUserLists('demo');
  const order = { include: { items: { orderBy: itemOrder } } };
  expect(vi.mocked(prisma.list.findUnique).mock.calls[0]?.[0]).toMatchObject(order);
  expect(vi.mocked(prisma.list.findMany).mock.calls[0]?.[0]).toMatchObject(order);
});

describe('toggleListLike', () => {
  it.each([
    { removed: 1, created: 0, liked: false },
    { removed: 0, created: 1, liked: true },
    { removed: 0, created: 0, liked: true },
  ])('notifies only for an inserted like ($removed removed, $created created)', async ({
    removed, created, liked,
  }) => {
    vi.mocked(prisma.listLike.deleteMany).mockResolvedValue({ count: removed });
    vi.mocked(prisma.listLike.createMany).mockResolvedValue({ count: created });
    vi.mocked(prisma.listLike.count).mockResolvedValue(7);
    await expect(toggleListLike('viewer', 'my-list')).resolves.toEqual({ liked, likeCount: 7 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const where = { listId: 'my-list', userId: 'viewer' };
    expect(prisma.listLike.deleteMany).toHaveBeenCalledWith({ where });
    if (removed) {
      expect(prisma.listLike.createMany).not.toHaveBeenCalled();
    } else {
      expect(prisma.listLike.createMany).toHaveBeenCalledWith({ data: [where], skipDuplicates: true });
    }
    expect(createNotification).toHaveBeenCalledTimes(created);
  });
});
