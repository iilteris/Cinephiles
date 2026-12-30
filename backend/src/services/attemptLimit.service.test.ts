import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/redis.js', () => import('../testing/fakeRedis.js'));
vi.mock('../utils/password.js', () => ({
  verifyPassword: vi.fn(async (plain: string) => plain === 'correct'),
}));

import { redis } from '../config/redis.js';
import { store, ttl } from '../testing/fakeRedis.js';
import { TooManyRequestsError } from '../utils/errors.js';
import { verifyPassword } from '../utils/password.js';
import {
  clearLoginAttempts,
  confirmPassword,
  consumeAttempt,
  verifyLoginPassword,
} from './attemptLimit.service.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  store.clear();
  ttl.clear();
});

const login = (plain: string, ip = '1.1.1.1', account = 'u1') =>
  verifyLoginPassword({ account, ip, plain, hash: 'hash' });

async function fail(times: number, ip?: string) {
  for (let i = 0; i < times; i++) await login('wrong', ip);
}

describe('verifyLoginPassword', () => {
  it('blocks an IP from an account after 5 wrong passwords, even with the right one', async () => {
    await fail(5);
    await expect(login('correct')).rejects.toThrow(TooManyRequestsError);
  });

  it('does not check more than 5 passwords sent in parallel', async () => {
    await Promise.allSettled(Array.from({ length: 30 }, () => login('wrong')));
    expect(verifyPassword).toHaveBeenCalledTimes(5);
  });

  it('keeps the owner able to log in from another IP', async () => {
    await fail(5, '6.6.6.6');
    await expect(login('correct', '1.1.1.1')).resolves.toBe(true);
  });

  it('cannot lock the account for everyone from a single IP', async () => {
    await Promise.allSettled(Array.from({ length: 200 }, () => login('wrong', '6.6.6.6')));
    await expect(login('correct', '1.1.1.1')).resolves.toBe(true);
  });

  it('blocks the account after 50 wrong passwords spread over many IPs', async () => {
    for (let i = 0; i < 10; i++) await fail(5, `6.6.6.${i}`);
    await expect(login('correct', '9.9.9.9')).rejects.toThrow(TooManyRequestsError);
  });

  it('forgets the failures after a successful login', async () => {
    await fail(4);
    await login('correct');
    await fail(4);
    await expect(login('correct')).resolves.toBe(true);
  });

  it('can be unblocked with clearLoginAttempts', async () => {
    await fail(5);
    await clearLoginAttempts('u1', '1.1.1.1');
    await expect(login('correct')).resolves.toBe(true);
  });

  it('stores neither the account name nor the IP in the key', async () => {
    await login('wrong', '1.2.3.4', 'someone@example.com');
    expect([...store.keys()].join()).not.toMatch(/someone|1\.2\.3\.4/);
    expect([...ttl.values()].every((s) => s > 0)).toBe(true);
  });
});

describe('confirmPassword', () => {
  it('blocks a signed-in user after 5 wrong passwords', async () => {
    for (let i = 0; i < 5; i++) expect(await confirmPassword('u1', 'wrong', 'hash')).toBe(false);
    await expect(confirmPassword('u1', 'correct', 'hash')).rejects.toThrow(TooManyRequestsError);
  });

  it('does not affect login, so a stolen token cannot lock the owner out', async () => {
    for (let i = 0; i < 5; i++) await confirmPassword('u1', 'wrong', 'hash');
    await expect(login('correct')).resolves.toBe(true);
  });
});

describe('consumeAttempt', () => {
  it('allows the attempt when Redis is unavailable', async () => {
    vi.spyOn(redis, 'multi').mockImplementation(() => {
      throw new Error('connection lost');
    });
    await expect(consumeAttempt({ key: 'k', max: 1, windowSeconds: 60 })).resolves.toBe(true);
  });
});
