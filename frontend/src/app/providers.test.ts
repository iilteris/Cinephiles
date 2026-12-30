import { expect, it, vi } from 'vitest';
import { AppProviders } from './providers';

const state = vi.hoisted(() => ({ user: null as { id: string; role: string } | null }));
vi.mock('@/features/auth/authStore', () => ({
  useAuthStore: (select: (value: typeof state) => string) => select(state),
}));

it('remounts the query cache on logout, account switches and role changes', () => {
  const scope = (id?: string, role = 'USER') => {
    state.user = id ? { id, role } : null;
    return AppProviders({}).props.children.props.children.key;
  };
  const initial = scope('a');
  expect(scope('a')).toBe(initial);
  expect(scope('b')).not.toBe(initial);
  expect(scope('a', 'ADMIN')).not.toBe(initial);
  expect(scope()).not.toBe(initial);
});
