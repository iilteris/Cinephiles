import { expect, it } from 'vitest';
import { readLinkToken } from './useLinkToken';

it('reads both generations of email links and prefers the fragment', () => {
  expect(readLinkToken('#token=new', '?token=old')).toBe('new');
  expect(readLinkToken('', '?token=old')).toBe('old');
  expect(readLinkToken('#review', '')).toBeNull();
});
