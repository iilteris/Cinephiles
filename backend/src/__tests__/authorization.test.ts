import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../config/db.js';
import { signAccessToken } from '../utils/jwt.js';

vi.mock('../config/db.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(), count: vi.fn() },
    list: { findUnique: vi.fn(), count: vi.fn() },
    listLike: { findUnique: vi.fn() },
    notification: { findUnique: vi.fn(), update: vi.fn() },
    report: { count: vi.fn() },
    content: { count: vi.fn() },
    review: { count: vi.fn() },
    reviewComment: { count: vi.fn() },
  },
}));

const app = createApp();

// Exercise the mounted middleware and handlers without opening a listening port.
async function status(path: string, id?: string, method = 'GET') {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = '/api' + path;
  if (id) {
    const token = signAccessToken({ sub: id, username: id, role: 'USER', ver: 0 });
    req.headers.authorization = 'Bearer ' + token;
  }
  const res = new ServerResponse(req);
  const done = new Promise<number>((resolve) => {
    res.end = () => {
      resolve(res.statusCode);
      return res;
    };
  });
  app(req, res);
  return done;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockImplementation(async ({ where }) => ({
    role: where.id === 'admin' ? 'ADMIN' : 'USER', isSuspended: false, tokenVersion: 0,
  }) as never);
  vi.mocked(prisma.list.findUnique).mockResolvedValue({
    userId: 'owner', visibility: 'PRIVATE', items: [], _count: { likes: 0 },
  } as never);
  vi.mocked(prisma.notification.findUnique).mockResolvedValue({ recipientId: 'owner' } as never);
});

it('uses the current role to guard the admin router', async () => {
  expect(await status('/admin/dashboard')).toBe(401);
  expect(await status('/admin/dashboard', 'other')).toBe(403);
  expect(prisma.user.count).not.toHaveBeenCalled();
  expect(await status('/admin/dashboard', 'admin')).toBe(200);
});

it('only returns private lists to the owner', async () => {
  for (const viewer of [undefined, 'other', 'admin']) {
    expect(await status('/lists/private', viewer)).toBe(403);
  }
  expect(await status('/lists/private', 'owner')).toBe(200);
});

it('only allows the recipient to mark a notification as read', async () => {
  const mark = (id?: string) => status('/notifications/item/read', id, 'PATCH');
  expect(await mark()).toBe(401);
  expect(await mark('other')).toBe(403);
  expect(await mark('admin')).toBe(403);
  expect(prisma.notification.update).not.toHaveBeenCalled();
  expect(await mark('owner')).toBe(200);
  expect(prisma.notification.update).toHaveBeenCalledOnce();
});
