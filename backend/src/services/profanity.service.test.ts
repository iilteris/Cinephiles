import { describe, expect, it } from 'vitest';
import { containsProfanity } from './profanity.service.js';

describe('containsProfanity', () => {
  it.each(['piç', 'Piç', 'oç!', 'götüne', 'PİÇ', 'PIÇ', 'SİK', 'SIKTIR', 'SHIT', 'pic\u0327', 'what the fuck'])('finds "%s"', (text) => {
    expect(containsProfanity(text)).toBe(true);
  });

  it.each(['klasik bir film', 'koç burcu', 'üç göz', 'SIK SIK İZLERİM', 'beni sinemaya götür', 'kıpiçak', '', null, undefined])(
    'allows "%s"',
    (text) => {
      expect(containsProfanity(text)).toBe(false);
    },
  );
});
