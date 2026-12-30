import express from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import { errorHandler } from '../../middleware/error.middleware.js';
import { usersRouter } from './users.routes.js';
import * as service from './users.service.js';

vi.mock('./users.service.js', () => ({
  getMe: vi.fn(),
  updateMe: vi.fn(),
  changePassword: vi.fn(),
  getByUsername: vi.fn(),
  searchUsers: vi.fn(),
  getReviews: vi.fn(),
}));
vi.mock('../../middleware/auth.middleware.js', () => ({
  requireAuth: vi.fn((_req, _res, next) => next()),
  optionalAuth: vi.fn((_req, _res, next) => next()),
}));
vi.mock('../../middleware/avatar.middleware.js', () => ({ avatarUpload: vi.fn() }));
vi.mock('../../middleware/rateLimit.middleware.js', () => ({ avatarRateLimiter: vi.fn() }));

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { sub: 'u1', username: 'alice', role: 'USER' };
  next();
});
app.use('/users', usersRouter);
app.use(errorHandler);

beforeEach(() => vi.clearAllMocks());

it('serves the legacy profile only when q is absent', async () => {
  vi.mocked(service.getByUsername).mockResolvedValue({ username: 'search' } as never);
  vi.mocked(service.searchUsers).mockResolvedValue([]);
  await request(app).get('/users/search').expect(200, { username: 'search' });
  expect(service.getByUsername).toHaveBeenCalledWith('search', 'u1');
  await request(app).get('/users/search?q=alice').expect(200, []);
  expect(service.searchUsers).toHaveBeenCalledWith('alice');
  await request(app).get('/users/search?q=').expect(400);
  expect(service.getByUsername).toHaveBeenCalledTimes(1);
});

it('accepts an unchanged reserved name only for its owner', async () => {
  const body = { username: 'search', bio: 'Updated' };
  vi.mocked(service.getMe).mockResolvedValueOnce({ username: 'search' } as never);
  vi.mocked(service.updateMe).mockResolvedValue({} as never);
  await request(app).patch('/users/me').send(body).expect(200);
  expect(service.getMe).toHaveBeenCalledWith('u1');
  expect(service.updateMe).toHaveBeenCalledWith('u1', { bio: 'Updated' });
  vi.mocked(service.getMe).mockResolvedValueOnce({ username: 'alice' } as never);
  await request(app).patch('/users/me').send(body).expect(400);
  expect(service.updateMe).toHaveBeenCalledTimes(1);
});

it('validates review pages and returns the array directly', async () => {
  vi.mocked(service.getReviews).mockResolvedValue([]);
  await request(app).get('/users/alice/reviews').expect(200, []);
  expect(service.getReviews).toHaveBeenCalledWith('alice', 20, 'u1', 1);
  await request(app).get('/users/alice/reviews?page=500&limit=5').expect(200, []);
  expect(service.getReviews).toHaveBeenCalledWith('alice', 5, 'u1', 500);
  for (const page of [0, 1.5, 501]) {
    await request(app).get('/users/alice/reviews?page=' + page).expect(400);
  }
});

it('sets the refresh cookie on password change and omits refreshToken from the body', async () => {
  vi.mocked(service.changePassword).mockResolvedValue({
    user: { id: 'u1', username: 'alice' },
    accessToken: 'access-2',
    refreshToken: 'refresh-2',
  } as never);

  const res = await request(app)
    .post('/users/me/password')
    .send({
      currentPassword: 'old-password',
      newPassword: 'new-password-1',
      confirmPassword: 'new-password-1',
    })
    .expect(200);

  expect(service.changePassword).toHaveBeenCalledWith('u1', 'old-password', 'new-password-1');
  expect(res.body).toEqual({ user: { id: 'u1', username: 'alice' }, accessToken: 'access-2' });
  expect(res.body).not.toHaveProperty('refreshToken');
  const setCookie = res.headers['set-cookie'];
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [String(setCookie)] : [];
  const refreshCookie = cookies.find((c) => c.startsWith('cp_refresh='));
  expect(refreshCookie).toMatch(/^cp_refresh=refresh-2;/);
  expect(refreshCookie).toMatch(/; HttpOnly/i);
  expect(refreshCookie).toMatch(/; SameSite=Strict/i);
  expect(refreshCookie).toMatch(/; Path=\/api\/auth(;|$)/);
});
