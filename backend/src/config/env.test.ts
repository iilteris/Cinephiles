import { describe, expect, it } from 'vitest';
import { EnvSchema } from './env.js';

const ACCESS = 'a'.repeat(32);
const REFRESH = 'b'.repeat(32);

const errorsOf = (access: string, refresh: string) => {
  const result = EnvSchema.safeParse({
    ...process.env,
    JWT_ACCESS_SECRET: access,
    JWT_REFRESH_SECRET: refresh,
  });
  return result.success ? {} : result.error.flatten().fieldErrors;
};

describe('JWT keys', () => {
  it('accepts two different keys of 32 characters', () => {
    expect(errorsOf(ACCESS, REFRESH)).toEqual({});
  });

  it('refuses a key shorter than 32 characters', () => {
    expect(errorsOf('a'.repeat(31), REFRESH)).toHaveProperty('JWT_ACCESS_SECRET');
    expect(errorsOf(ACCESS, 'b'.repeat(31))).toHaveProperty('JWT_REFRESH_SECRET');
  });

  it('refuses example values even when they are long enough', () => {
    const example = 'replace-with-strong-refresh-secret';
    expect(errorsOf(example, REFRESH)).toHaveProperty('JWT_ACCESS_SECRET');
    expect(errorsOf(ACCESS, example)).toHaveProperty('JWT_REFRESH_SECRET');
  });

  it('refuses the same key for both tokens', () => {
    expect(errorsOf(ACCESS, ACCESS)).toHaveProperty('JWT_REFRESH_SECRET');
  });
});

describe('token lifetimes', () => {
  const parse = (value: string) =>
    EnvSchema.safeParse({
      ...process.env,
      JWT_ACCESS_SECRET: ACCESS,
      JWT_REFRESH_SECRET: REFRESH,
      JWT_ACCESS_TTL: value,
      JWT_REFRESH_TTL: value,
    });

  it.each(['30s', '15m', '1h', '7d', '2w'])('accepts %s', (value) => {
    expect(parse(value).success).toBe(true);
  });

  it.each(['900', '0m', '7 days', '15M', '-1h', ''])('refuses "%s"', (value) => {
    const result = parse(value);
    expect(result.success ? {} : result.error.flatten().fieldErrors).toMatchObject({
      JWT_ACCESS_TTL: expect.any(Array),
      JWT_REFRESH_TTL: expect.any(Array),
    });
  });
});
