import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { apiClient, refreshSession, replaceSession } from './client';
import { useAuthStore } from '../features/auth/authStore';

// Ağ kullanmadan axios interceptor'larının davranışını doğrular
// (Authorization ekleme ve 401'de tek seferlik token yenileme + yeniden deneme).
// axios sürüm yükseltmelerinde header/config birleştirme davranışını güvenceye alır.
type Seen = { url?: string; auth?: unknown };

function adapterWith(statusFor: (cfg: InternalAxiosRequestConfig) => number, seen: Seen[]) {
  const adapter: AxiosAdapter = async (config) => {
    seen.push({ url: config.url, auth: config.headers.Authorization });
    const status = statusFor(config);
    const response = { data: { ok: status === 200 }, status, statusText: '', headers: {}, config };
    if (status >= 400) {
      throw new AxiosError('fail', String(status), config, undefined, response);
    }
    return response;
  };
  return adapter;
}

const user = { id: 'u1', username: 'u', email: 'u@x.co' } as never;
const refreshError = (status: number) =>
  new AxiosError('fail', String(status), undefined, undefined, {
    status,
    data: {},
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });
const acceptsNew = (cfg: InternalAxiosRequestConfig) =>
  cfg.headers.Authorization === 'Bearer new' ? 200 : 401;

beforeEach(() => {
  useAuthStore.setState({ accessToken: null, user: null });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('apiClient interceptor', () => {
  it('store\'daki access token\'ı Bearer header olarak ekler', async () => {
    useAuthStore.setState({ accessToken: 'acc-1' });
    const seen: Seen[] = [];
    await apiClient.get('/me', { adapter: adapterWith(() => 200, seen) });
    expect(seen[0]?.auth).toBe('Bearer acc-1');
  });

  it('açıkça verilen Authorization header\'ını ezmez', async () => {
    useAuthStore.setState({ accessToken: 'acc-1' });
    const seen: Seen[] = [];
    await apiClient.get('/me', {
      adapter: adapterWith(() => 200, seen),
      headers: { Authorization: 'Bearer custom' },
    });
    expect(seen[0]?.auth).toBe('Bearer custom');
  });

  it('sends cookies, so the browser keeps the refresh token cookie', () => {
    expect(apiClient.defaults.withCredentials).toBe(true);
  });

  it('401 alınca token\'ı çerezle yeniler ve isteği yeni token ile tekrarlar', async () => {
    useAuthStore.setState({ accessToken: 'old', user });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: 'new', user } });
    const seen: Seen[] = [];
    const res = await apiClient.get('/lists', { adapter: adapterWith(acceptsNew, seen) });
    expect(res.status).toBe(200);
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, config] = post.mock.calls[0] ?? [];
    expect(url).toBe(`${apiClient.defaults.baseURL}/auth/refresh`);
    // No token in the body: the browser sends the HttpOnly cookie
    expect(body).toBeUndefined();
    expect(config).toMatchObject({
      withCredentials: true,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    expect(seen.map((s) => s.auth)).toEqual(['Bearer old', 'Bearer new']);
    expect(useAuthStore.getState().accessToken).toBe('new');
  });

  // After a reload the user is known but the access token, kept only in memory, is gone
  it('restores the access token before the first requests after a reload', async () => {
    useAuthStore.setState({ accessToken: null, user });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: 'new', user } });
    const seen: Seen[] = [];
    const adapter = adapterWith(acceptsNew, seen);
    await Promise.all([apiClient.get('/lists', { adapter }), apiClient.get('/me', { adapter })]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(seen.map((s) => s.auth)).toEqual(['Bearer new', 'Bearer new']);
  });

  it('does not try to refresh for a visitor who is not logged in', async () => {
    const post = vi.spyOn(axios, 'post');
    const seen: Seen[] = [];
    await expect(
      apiClient.get('/lists', { adapter: adapterWith(() => 401, seen) }),
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(post).not.toHaveBeenCalled();
    expect(seen[0]?.auth).toBeUndefined();
  });

  it('gives the refresh request the same timeout as other requests', async () => {
    useAuthStore.setState({ accessToken: 'old', user });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: 'new', user } });
    await apiClient.get('/lists', { adapter: adapterWith(acceptsNew, []) });
    expect(post.mock.calls[0]?.[2]).toMatchObject({ timeout: apiClient.defaults.timeout });
  });

  it('does not wait for a refresh before an auth request such as login', async () => {
    useAuthStore.setState({ accessToken: null, user });
    const post = vi.spyOn(axios, 'post');
    const seen: Seen[] = [];
    await apiClient.post('/auth/login', {}, { adapter: adapterWith(() => 200, seen) });
    expect(post).not.toHaveBeenCalled();
    expect(seen[0]?.auth).toBeUndefined();
  });

  // A backend that is restarting must not log the user out of every tab
  it('keeps the user when the refresh fails for another reason than a refused token', async () => {
    useAuthStore.setState({ accessToken: 'old', user });
    vi.spyOn(axios, 'post').mockRejectedValue(refreshError(502));
    await expect(
      apiClient.get('/lists', { adapter: adapterWith(() => 401, []) }),
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(useAuthStore.getState().user).toBe(user);
  });

  it('yenileme başarısızsa oturumu temizler ve 401 hatasını iletir', async () => {
    useAuthStore.setState({ accessToken: 'old', user });
    vi.spyOn(axios, 'post').mockRejectedValue(refreshError(401));
    const seen: Seen[] = [];
    await expect(
      apiClient.get('/lists', { adapter: adapterWith(() => 401, seen) }),
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(useAuthStore.getState()).toMatchObject({ accessToken: null, user: null });
    expect(seen).toHaveLength(1);
  });
});

it('never retries a mutation with another account from the shared cookie', async () => {
  useAuthStore.setState({ accessToken: 'old', user });
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { user: { id: 'u2' }, accessToken: 'new' } });
  const seen: Seen[] = [];
  await expect(apiClient.patch('/users/me', {}, { adapter: adapterWith(acceptsNew, seen) }))
    .rejects.toMatchObject({ response: { status: 401 } });
  expect(seen.map((request) => request.auth)).toEqual(['Bearer old']);
  expect(useAuthStore.getState().user).toBeNull();
});

it('cancels pending writes if restoring the session finds another account', async () => {
  useAuthStore.setState({ user });
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { user: { id: 'u2' }, accessToken: 'new' } });
  const seen: Seen[] = [];
  await expect(apiClient.patch('/users/me', {}, { adapter: adapterWith(() => 200, seen) }))
    .rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(seen).toHaveLength(0);
});

it('drops a late profile response after logout', async () => {
  useAuthStore.setState({ user, accessToken: 'old' });
  const adapter = adapterWith(() => {
    useAuthStore.getState().clear();
    return 200;
  }, []);
  await expect(apiClient.get('/users/me', { adapter })).rejects.toMatchObject({
    code: 'ERR_CANCELED',
  });
});

describe('replaceSession', () => {
  // Like navigator.locks: one holder at a time, and a nested request never gets its turn
  const stubLocks = () => {
    let last: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, fn: () => Promise<unknown>) => {
          const run = last.then(fn);
          last = run.catch(() => undefined);
          return run;
        },
      },
    });
  };
  afterEach(() => vi.unstubAllGlobals());

  it('makes a refresh wait, so it is not sent with the cookie that has just been revoked', async () => {
    stubLocks();
    useAuthStore.setState({ user, accessToken: 'old' });
    const post = vi.spyOn(axios, 'post');
    let answer = (_: { user: never; accessToken: string }) => {};
    const changing = replaceSession(() => new Promise((resolve) => (answer = resolve)));
    await new Promise((resolve) => setTimeout(resolve));

    const refreshing = refreshSession('old');
    await new Promise((resolve) => setTimeout(resolve));
    answer({ user, accessToken: 'new' });

    await changing;
    expect(await refreshing).toBe('new');
    expect(post).not.toHaveBeenCalled();
  });

  it('renews an expired access token outside the lock and sends the request again', async () => {
    stubLocks();
    useAuthStore.setState({ user, accessToken: 'expired' });
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { user, accessToken: 'new' } });
    const seen: Seen[] = [];
    const adapter = adapterWith(acceptsNew, seen);

    await replaceSession(async (config) => {
      await apiClient.post('/users/me/password', {}, { ...config, adapter });
      return { user, accessToken: 'after-change' };
    });

    expect(seen.map((s) => s.auth)).toEqual(['Bearer expired', 'Bearer new']);
    expect(useAuthStore.getState().accessToken).toBe('after-change');
  });

  it('renews the token it sent, not the one from before a running refresh', async () => {
    stubLocks();
    useAuthStore.setState({ user, accessToken: 'first' });
    vi.spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { user, accessToken: 'second' } })
      .mockResolvedValueOnce({ data: { user, accessToken: 'new' } });
    const seen: Seen[] = [];
    const adapter = adapterWith(acceptsNew, seen);

    const refreshing = refreshSession('first');
    await replaceSession(async (config) => {
      await apiClient.post('/users/me/password', {}, { ...config, adapter });
      return { user, accessToken: 'after-change' };
    });
    await refreshing;

    expect(seen.map((s) => s.auth)).toEqual(['Bearer second', 'Bearer new']);
  });

  it('does not wait for its own lock when the access token cannot be renewed', async () => {
    stubLocks();
    useAuthStore.setState({ user, accessToken: null });
    vi.spyOn(axios, 'post').mockRejectedValue(refreshError(503));
    const seen: Seen[] = [];
    const adapter = adapterWith(acceptsNew, seen);
    const result = replaceSession(async (config) =>
      (await apiClient.post('/users/me/password', {}, { ...config, adapter })).data,
    ).catch((err: AxiosError) => err.response?.status);
    const deadlock = new Promise((resolve) => setTimeout(resolve, 500, 'deadlock'));

    expect(await Promise.race([result, deadlock])).toBe(401);
    expect(useAuthStore.getState().user).not.toBeNull();
  });

  it('passes other errors on without sending the request twice', async () => {
    stubLocks();
    useAuthStore.setState({ user, accessToken: 'new' });
    const seen: Seen[] = [];
    const adapter = adapterWith(() => 400, seen);
    await expect(
      replaceSession(async (config) =>
        (await apiClient.post('/users/me/password', {}, { ...config, adapter })).data),
    ).rejects.toMatchObject({ response: { status: 400 } });
    expect(seen).toHaveLength(1);
    expect(useAuthStore.getState().accessToken).toBe('new');
  });
});
