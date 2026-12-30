import { expect, it } from 'vitest';
import { registerSchema } from '../api/auth/auth.validator.js';
import { updateMeSchema } from '../api/users/users.validator.js';
import { usernameSchema } from './username.js';

it.each(['search', 'ab', 'a'.repeat(25), 'Alice', 'a-b'])('rejects %s in both forms', (username) => {
  expect(registerSchema.shape.username.safeParse(username).success).toBe(false);
  expect(updateMeSchema.safeParse({ username }).success).toBe(false);
});

it.each(['a_1', 'a'.repeat(24), 'searcher'])('accepts %s', (name) => {
  expect(usernameSchema.parse(name)).toBe(name);
});
