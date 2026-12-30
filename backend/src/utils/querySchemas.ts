import { z } from 'zod';

// A page size from the query string. Values over the maximum are cut to it rather than
// refused: the lists page asks for 20 more each time the user scrolls.
export const limitParam = (fallback: number, max = 50) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .default(fallback)
    .transform((n) => Math.min(n, max));

export const pageParam = z.coerce.number().int().min(1).max(500).default(1);

// Languages the app asks TMDB for. Anything else would only add cache keys and calls.
export const langParam = z.enum(['tr-TR', 'en-US']).default('tr-TR');
