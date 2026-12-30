import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/db.js', () => ({
  prisma: { content: { upsert: vi.fn() }, review: { aggregate: vi.fn() } },
}));
vi.mock('../../services/tmdb.service.js', () => ({ detail: vi.fn() }));

import { prisma } from '../../config/db.js';
import * as tmdb from '../../services/tmdb.service.js';
import { getDetail } from './content.service.js';
import { personSearchSchema } from './content.validator.js';

describe('getDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.content.upsert).mockResolvedValue({ id: 'shared' } as never);
    vi.mocked(prisma.review.aggregate).mockResolvedValue({ _avg: { rating: null }, _count: 0 } as never);
    vi.mocked(tmdb.detail).mockImplementation(async (_type, _id, language) =>
      ({ title: language, overview: language, genres: [] }) as never);
  });

  it('requests both languages in parallel and writes only Turkish to the shared row', async () => {
    const result = getDetail('movie', 10, 'en-US', 'US');
    expect(tmdb.detail).toHaveBeenCalledTimes(2);
    expect(tmdb.detail).toHaveBeenCalledWith('movie', 10, 'en-US', 'US');
    expect(tmdb.detail).toHaveBeenCalledWith('movie', 10, 'tr-TR', 'US');
    await expect(result).resolves.toMatchObject({ title: 'en-US', overview: 'en-US', contentId: 'shared' });
    const shared = { title: 'tr-TR', overview: 'tr-TR' };
    expect(vi.mocked(prisma.content.upsert).mock.calls[0]?.[0]).toMatchObject({
      create: shared,
      update: shared,
    });
  });

  it('answers without the Turkish detail and leaves an existing row unchanged', async () => {
    vi.mocked(tmdb.detail).mockImplementation(async (_type, _id, language) => {
      if (language === 'tr-TR') throw new Error('timeout');
      return { title: language, overview: language, genres: [] } as never;
    });
    await expect(getDetail('movie', 10, 'en-US')).resolves.toMatchObject({ title: 'en-US' });
    expect(vi.mocked(prisma.content.upsert).mock.calls[0]?.[0]).toMatchObject({
      create: { title: 'en-US' },
      update: {},
    });
    expect(vi.mocked(prisma.content.upsert).mock.calls[0]?.[0].update).toEqual({});
  });

  it('requests Turkish only once for a Turkish visitor', async () => {
    await expect(getDetail('tv', 10, 'tr-TR')).resolves.toMatchObject({ title: 'tr-TR' });
    expect(tmdb.detail).toHaveBeenCalledTimes(1);
  });
});

it('trims person searches before checking the 1 to 200 character range', () => {
  const q = 'a'.repeat(200);
  expect(personSearchSchema.parse({ q: ` ${q} ` }).q).toBe(q);
  expect(personSearchSchema.safeParse({ q: '  ' }).success).toBe(false);
  expect(personSearchSchema.safeParse({ q: q + 'a' }).success).toBe(false);
});
