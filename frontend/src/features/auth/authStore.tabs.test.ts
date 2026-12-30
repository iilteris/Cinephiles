import { beforeEach, expect, it, vi } from 'vitest';

const user = { id: 'u1', username: 'u', email: 'u@x.co' };
const data = new Map<string, string>();
const reload = vi.fn();
let tabs: EventTarget;

// The store reads window and localStorage when it is loaded, so both come first
async function loadStore() {
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  tabs = Object.assign(new EventTarget(), { localStorage, location: { reload } });
  vi.stubGlobal('window', tabs);
  vi.stubGlobal('localStorage', localStorage);
  vi.resetModules();
  return import('./authStore');
}

const store = (saved: unknown) =>
  data.set('cp-auth', JSON.stringify({ state: { user: saved }, version: 1 }));
const otherTabWrote = () =>
  tabs.dispatchEvent(Object.assign(new Event('storage'), { key: 'cp-auth' }));

beforeEach(() => {
  data.clear();
  reload.mockClear();
});

it('takes over a session that another tab started, and does not overwrite it', async () => {
  const { useAuthStore } = await loadStore();
  store(user);
  otherTabWrote();
  await vi.waitFor(() => expect(useAuthStore.getState().user).toEqual(user));
  // Any later write, such as a failed login, stores the user again
  useAuthStore.setState({ isLoading: false });
  expect(JSON.parse(data.get('cp-auth') ?? '{}').state.user).toEqual(user);
  expect(reload).not.toHaveBeenCalled();
});

it('reloads a signed-in tab only when the account changed', async () => {
  store(user);
  const { useAuthStore } = await loadStore();
  expect(useAuthStore.getState().user).toEqual(user);
  otherTabWrote();
  expect(reload).not.toHaveBeenCalled();
  store({ ...user, id: 'u2' });
  otherTabWrote();
  expect(reload).toHaveBeenCalledTimes(1);
});
