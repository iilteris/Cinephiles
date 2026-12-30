import { expect, it } from 'vitest';
import { checkSeedTarget } from './seedGuard.js';

const dev = 'postgresql://localhost:5433/movie_tv_review?schema=public';
const scan = 'postgresql://localhost:5432/zap?schema=public';

it('accepts only the local development and CI targets', () => {
  expect(() => checkSeedTarget({ DATABASE_URL: dev })).not.toThrow();
  expect(() => checkSeedTarget({ DATABASE_URL: scan, GITHUB_ACTIONS: 'true' })).not.toThrow();
  for (const env of [
    { DATABASE_URL: dev, NODE_ENV: 'production' },
    { DATABASE_URL: scan },
    { DATABASE_URL: dev.replace('localhost', 'example.org') },
    { DATABASE_URL: dev + '&host=example.org' },
    { DATABASE_URL: dev.replace('movie_tv_review', 'other') },
  ]) expect(() => checkSeedTarget(env)).toThrow('Seeding requires');
});
