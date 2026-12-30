import { describe, expect, it } from 'vitest';
import { flattenPages, getNextPageParam } from './pagination';

describe('array pagination', () => {
  const full = Array.from({ length: 20 }, (_, i) => ({ id: String(i) }));

  it('continues past 50 rows when the last page is full', () => {
    expect(getNextPageParam(full, [full])).toBe(2);
    expect(getNextPageParam(full, [full, full, full])).toBe(4);
  });

  it('stops on a short or empty page', () => {
    const short = full.slice(1);
    expect(getNextPageParam(short, [full, short])).toBeUndefined();
    expect(getNextPageParam([], [full, []])).toBeUndefined();
  });

  it('keeps the first occurrence of each id in page order', () => {
    const pages = [[{ id: 'b', value: 1 }], [{ id: 'b', value: 2 }, { id: 'a', value: 3 }]];
    expect(flattenPages(pages)).toEqual([{ id: 'b', value: 1 }, { id: 'a', value: 3 }]);
  });
});
