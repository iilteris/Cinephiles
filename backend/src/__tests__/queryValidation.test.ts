import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../app.js';

// The checks run before any handler, so these requests never reach the database
describe('query string validation', () => {
  const app = createApp();

  it.each([
    // Every unknown language used to become a new cache key and new TMDB calls
    '/api/users/demo/favorites?language=xx-123',
    '/api/users/demo/reviews?limit=abc',
    '/api/reviews/popular?windowDays=abc',
    '/api/lists/popular?limit=0',
  ])('refuses %s with 400', async (url) => {
    const res = await request(app).get(url);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });
});
