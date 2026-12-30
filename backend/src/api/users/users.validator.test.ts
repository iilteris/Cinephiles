import { describe, expect, it } from 'vitest';
import { updateMeSchema } from './users.validator.js';

describe('updateMeSchema avatarUrl', () => {
  const urlOf = (length: number) => 'https://example.com/'.padEnd(length, 'a');

  it('accepts an address of 2048 characters', () => {
    expect(updateMeSchema.safeParse({ avatarUrl: urlOf(2048) }).success).toBe(true);
  });

  it('refuses a longer address', () => {
    expect(updateMeSchema.safeParse({ avatarUrl: urlOf(2049) }).success).toBe(false);
  });

  it('still clears the avatar with an empty value', () => {
    expect(updateMeSchema.parse({ avatarUrl: '' }).avatarUrl).toBeNull();
  });
});
