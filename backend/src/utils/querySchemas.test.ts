import { describe, expect, it } from 'vitest';
import { feedQuerySchema } from '../api/reviews/reviews.validator.js';
import { myListsQuerySchema, popularListsQuerySchema } from '../api/lists/lists.validator.js';
import { favoritesQuerySchema, userReviewsQuerySchema } from '../api/users/users.validator.js';
import { notificationsQuerySchema } from '../api/notifications/notifications.validator.js';

// Query strings used to reach the services unchecked: Number('abc') gave NaN and an
// Invalid Date, which ended in a 500, and any language became a new cache key.
describe('query schemas', () => {
  it('accepts only the two languages the app has', () => {
    expect(favoritesQuerySchema.parse({})).toEqual({ language: 'tr-TR' });
    expect(favoritesQuerySchema.parse({ language: 'en-US' })).toEqual({ language: 'en-US' });
    expect(favoritesQuerySchema.safeParse({ language: 'xx-123' }).success).toBe(false);
  });

  it.each([
    ['feed', feedQuerySchema, { windowDays: 7, limit: 10 }],
    ['popular lists', popularListsQuerySchema, { limit: 10, page: 1 }],
    ['user reviews', userReviewsQuerySchema, { limit: 20, page: 1 }],
    ['notifications', notificationsQuerySchema, { page: 1 }],
  ] as const)('fills in the defaults for %s', (_name, schema, expected) => {
    expect(schema.parse({})).toEqual(expected);
  });

  it('accepts popular list pages through 500', () => {
    expect(popularListsQuerySchema.parse({ page: '500' })).toEqual({ limit: 10, page: 500 });
    for (const page of ['0', '1.5', '501', 'abc']) {
      expect(popularListsQuerySchema.safeParse({ page }).success).toBe(false);
    }
  });

  // The lists page asks for 20 more each time the user scrolls
  it('cuts a large page size to the maximum instead of refusing it', () => {
    expect(popularListsQuerySchema.parse({ limit: '80' })).toEqual({ limit: 50, page: 1 });
    expect(feedQuerySchema.parse({ limit: '500', windowDays: '30' })).toEqual({
      limit: 50,
      windowDays: 30,
    });
  });

  it.each([
    ['a word as limit', feedQuerySchema, { limit: 'abc' }],
    ['a word as window', feedQuerySchema, { windowDays: 'abc' }],
    ['a zero limit', userReviewsQuerySchema, { limit: '0' }],
    ['a window past ten years', feedQuerySchema, { windowDays: '100000' }],
    ['a negative page', notificationsQuerySchema, { page: '-1' }],
    ['a word as TMDB id', myListsQuerySchema, { tmdbId: 'abc' }],
    ['an unknown content type', myListsQuerySchema, { tmdbId: '5', type: 'book' }],
  ] as const)('refuses %s', (_name, schema, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });

  it('reads a TMDB reference for the lists menu', () => {
    expect(myListsQuerySchema.parse({ tmdbId: '550', type: 'movie' })).toEqual({
      tmdbId: 550,
      type: 'movie',
    });
    expect(myListsQuerySchema.parse({})).toEqual({});
  });
});
