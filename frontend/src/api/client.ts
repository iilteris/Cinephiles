import axios, {
  AxiosError,
  CanceledError,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';
import { useAuthStore } from '@/features/auth/authStore';
import type { AuthResponse } from '@/types/auth';

// Backend API ile iletişim kurmak için yapılandırılmış Axios istemcisi
// Temel URL ve zaman aşımı ayarlarını içerir.
// withCredentials: the browser sends and stores the HttpOnly refresh token cookie even
// when the API is on another origin of the same site (another port or subdomain).
export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? 'http://localhost:4000/api',
  timeout: 15_000, // 15 saniye zaman aşımı
  withCredentials: true,
});

// The API refuses the endpoints that set or read the refresh token cookie without
// this header: an HTML form on another site cannot send it.
export const CSRF_HEADERS = { 'X-Requested-With': 'XMLHttpRequest' } as const;

// İstek interceptor'ı: Her API çağrısına otomatik olarak Authorization header'ı ekler.
// The access token lives only in memory. After a reload the store still knows the user
// but has no token: the request waits for a refresh instead of going out anonymous.
type SessionRequest = InternalAxiosRequestConfig & {
  _account?: string | null;
  _retry?: boolean;
};

const currentAccount = () => useAuthStore.getState().user?.id ?? null;

function assertAccount(config: SessionRequest) {
  if (config._account !== currentAccount()) throw new CanceledError('Account changed');
}

apiClient.interceptors.request.use(async (config: SessionRequest) => {
  if (!config._retry) config._account = currentAccount();
  assertAccount(config);
  let token = useAuthStore.getState().accessToken;
  if (!token && !config._retry && useAuthStore.getState().user && !config.url?.includes('/auth/')) {
    token = await refreshSession();
    assertAccount(config);
  }
  // Token mevcutsa ve henüz header ayarlanmadıysa ekle
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Eşzamanlı birden fazla 401 hatası geldiğinde tek bir refresh isteği atmak için paylaşılan promise
let refreshPromise: Promise<string | null> | null = null;

// Tabs share the refresh token cookie but not refreshPromise. A token works only once,
// and the server ends the session when an old one is used again, so tabs must take
// turns; the one that waits then sends the cookie the other has just received.
// navigator.locks is missing on plain http origins other than localhost.
function withTabLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return fn();
  return navigator.locks.request('cp-auth-refresh', fn) as Promise<T>;
}

// Refresh token çerezini kullanarak yeni bir Access Token almayı dener
// Başarısızlık durumunda oturumu temizler
async function performRefresh(rejectedToken: string | null): Promise<string | null> {
  const { accessToken, user } = useAuthStore.getState();
  // Another request has refreshed since this one was sent
  if (accessToken && accessToken !== rejectedToken) return accessToken;
  // Without a user there is no session to restore
  if (!user) return null;
  try {
    // The timeout matters: requests and other tabs wait for this one
    const { data } = await axios.post(`${apiClient.defaults.baseURL}/auth/refresh`, undefined, {
      withCredentials: true,
      headers: CSRF_HEADERS,
      timeout: apiClient.defaults.timeout,
    });
    if (currentAccount() !== user.id) return null;
    // The cookie may have been replaced by another tab. Never adopt that account.
    if (data.user?.id !== user.id) {
      useAuthStore.getState().clear();
      return null;
    }
    useAuthStore.getState().setSession(data);
    return data.accessToken as string;
  } catch (err) {
    // Only a refused token ends the session. After a network error, a timeout or a
    // 5xx the cookie may still be good, and the next request tries again.
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    if ((status === 401 || status === 403) && currentAccount() === user.id) {
      useAuthStore.getState().clear();
    }
    return null;
  }
}

// Gets a new access token from the refresh token cookie. Concurrent callers share one
// request. `rejectedToken` is the access token the server has just refused, if any.
export function refreshSession(rejectedToken: string | null = null): Promise<string | null> {
  refreshPromise ??= withTabLock(() => performRefresh(rejectedToken)).finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

// Runs fn once no refresh is running in this tab or another. Logout uses it: a refresh
// that answers after the logout would otherwise store a new session.
export async function afterRefresh<T>(fn: () => Promise<T>): Promise<T> {
  await refreshPromise;
  return withTabLock(fn);
}

// Sends a request that ends the current session and answers with a new one. It holds the
// tab lock: a refresh sent meanwhile would use the old cookie, be refused and sign the user
// out. The lock is not reentrant, so `config` keeps the interceptors from refreshing under
// it, and an expired access token is renewed here, outside the lock.
export async function replaceSession(
  send: (config: AxiosRequestConfig) => Promise<AuthResponse>,
): Promise<void> {
  const config = { _retry: true, _account: currentAccount() } as AxiosRequestConfig;
  let usedToken: string | null = null;
  const attempt = () =>
    afterRefresh(async () => {
      // Read here: a refresh that was already running may have replaced it
      usedToken = useAuthStore.getState().accessToken;
      useAuthStore.getState().setSession(await send(config));
    });

  if (!useAuthStore.getState().accessToken) await refreshSession();
  try {
    await attempt();
  } catch (err) {
    if (!axios.isAxiosError(err) || err.response?.status !== 401) throw err;
    if (!(await refreshSession(usedToken))) throw err;
    await attempt();
  }
}

// Yanıt interceptor'ı: 401 (Yetkisiz) hatalarında otomatik token yenileme mekanizması
apiClient.interceptors.response.use(
  (res) => {
    assertAccount(res.config);
    return res;
  },
  async (error: AxiosError) => {
    const original = error.config as SessionRequest | undefined;
    const status = error.response?.status;

    // 401 hatası gelirse ve bu istek daha önce yeniden denenmemişse ve auth endpoint'i değilse
    if (status === 401 && original && !original._retry && !original.url?.includes('/auth/')) {
      assertAccount(original);
      original._retry = true;
      // Eğer başka bir refresh zaten devam ediyorsa onu bekle, yoksa yeni bir tane başlat
      const rejectedToken = String(original.headers.Authorization ?? '').replace('Bearer ', '');
      const newToken = await refreshSession(rejectedToken);
      // Yeni token alınabilmişse orijinal isteği yeni token ile tekrar gönder
      if (newToken) {
        assertAccount(original);
        original.headers.Authorization = `Bearer ${newToken}`;
        return apiClient(original);
      }
    }

    return Promise.reject(error);
  },
);
