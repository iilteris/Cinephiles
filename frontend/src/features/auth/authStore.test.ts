import { describe, it, expect, vi, afterEach } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import * as authApi from '@/api/auth.api';
import { apiClient } from '@/api/client';
import { usersApi } from '@/api/users.api';
import { authPersistOptions, useAuthStore } from './authStore';

const user = { id: 'u1', username: 'u', email: 'u@x.co' } as never;

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({ accessToken: null, user: null });
});

describe('auth store persistence', () => {
  // Anything in localStorage can be read by a script injected into the page
  it('keeps no token in localStorage', () => {
    const state = { ...useAuthStore.getState(), user, accessToken: 'acc-1' };
    expect(authPersistOptions.partialize?.(state)).toEqual({ user });
  });

  it('drops the tokens an older version stored', async () => {
    const old = { user, accessToken: 'acc-1', refreshToken: 'ref-1' };
    expect(await authPersistOptions.migrate?.(old, 0)).toEqual({ user: null });
  });
});

describe('initialize', () => {
  it('restores the session from the refresh token cookie', async () => {
    useAuthStore.setState({ user, accessToken: null });
    const fresh = { ...(user as object), username: 'renamed' };
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: 'new', user: fresh } });
    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState()).toMatchObject({ accessToken: 'new', user: fresh });
  });

  it('logs out when the cookie no longer works', async () => {
    useAuthStore.setState({ user, accessToken: null });
    vi.spyOn(axios, 'post').mockRejectedValue(
      new AxiosError('fail', '401', undefined, undefined, {
        status: 401,
        data: {},
        statusText: '',
        headers: {},
        config: {} as InternalAxiosRequestConfig,
      }),
    );
    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState()).toMatchObject({ accessToken: null, user: null });
  });

  it('sends nothing for a visitor who is not logged in', async () => {
    const post = vi.spyOn(axios, 'post');
    await useAuthStore.getState().initialize();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('logout', () => {
  // Otherwise the refresh answer could arrive after the logout and log the user back in
  it('waits for a refresh that is still running', async () => {
    useAuthStore.setState({ user, accessToken: null });
    let answer: (value: unknown) => void = () => undefined;
    vi.spyOn(axios, 'post').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let tokenAtLogout: string | null = 'not called';
    vi.spyOn(authApi, 'logout').mockImplementation(async () => {
      tokenAtLogout = useAuthStore.getState().accessToken;
    });
    const restoring = useAuthStore.getState().initialize();
    const loggingOut = useAuthStore.getState().logout();
    answer({ data: { accessToken: 'new', user } });
    await Promise.all([restoring, loggingOut]);
    // The refresh had finished, so the server got the rotated cookie
    expect(tokenAtLogout).toBe('new');
    expect(useAuthStore.getState()).toMatchObject({ accessToken: null, user: null });
  });
});

describe('register', () => {
  // The account works only after its email is verified
  it('logs nobody in', async () => {
    vi.spyOn(authApi, 'register').mockResolvedValue();
    await useAuthStore
      .getState()
      .register({ email: 'a@example.com', username: 'demo', password: 'secret-pass' });
    expect(useAuthStore.getState()).toMatchObject({ accessToken: null, user: null });
  });
});

it('clears local credentials and reports an unconfirmed logout', async () => {
  useAuthStore.setState({ user, accessToken: 'old' });
  vi.spyOn(authApi, 'logout').mockRejectedValue(new Error('offline'));
  await useAuthStore.getState().logout();
  expect(useAuthStore.getState()).toMatchObject({
    user: null,
    accessToken: null,
    logoutFailed: true,
  });
  useAuthStore.getState().setSession({ user, accessToken: 'new' });
  expect(useAuthStore.getState().logoutFailed).toBe(false);
});

describe('changePassword', () => {
  const input = {
    currentPassword: 'old-password',
    newPassword: 'new-password-1',
    confirmPassword: 'new-password-1',
  };

  it('stores the fresh session returned by the password change endpoint', async () => {
    useAuthStore.setState({ user, accessToken: 'old-token', logoutFailed: true });
    const freshUser = { ...(user as object), username: 'updated' } as never;
    vi.spyOn(usersApi, 'changePassword').mockResolvedValue({
      user: freshUser,
      accessToken: 'fresh-token',
    });

    await useAuthStore.getState().changePassword(input);

    expect(usersApi.changePassword).toHaveBeenCalledWith(input, expect.anything());
    expect(useAuthStore.getState()).toMatchObject({
      user: freshUser,
      accessToken: 'fresh-token',
      logoutFailed: false,
    });
  });

  // The lock is not reentrant: a missing access token must be renewed before it is taken.
  it('completes without deadlocking when the request triggers a token refresh under navigator.locks', async () => {
    useAuthStore.setState({ user, accessToken: null });
    let locked = false;
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, fn: () => Promise<unknown>) => {
          if (locked) throw new Error('non-reentrant lock deadlock');
          locked = true;
          try {
            return await fn();
          } finally {
            locked = false;
          }
        },
      },
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { user, accessToken: 'refreshed-token' } });
    const prevAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => ({
      data: { user, accessToken: 'post-password-token' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    });
    try {
      await useAuthStore.getState().changePassword(input);
    } finally {
      apiClient.defaults.adapter = prevAdapter;
      vi.unstubAllGlobals();
    }
    expect(useAuthStore.getState()).toMatchObject({
      user,
      accessToken: 'post-password-token',
    });
  });
});
