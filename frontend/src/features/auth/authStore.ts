import { create } from 'zustand';
import { persist, type PersistOptions } from 'zustand/middleware';
import type { AuthResponse, AuthUser } from '@/types/auth';
import * as authApi from '@/api/auth.api';
import { afterRefresh, refreshSession, replaceSession } from '@/api/client';
import { usersApi, type ChangePasswordInput, type UpdateMeInput } from '@/api/users.api';

// Kimlik doğrulama (auth) state arayüzü
// Kullanıcı bilgileri, token'lar ve auth işlemlerini tanımlar
interface AuthState {
  user: AuthUser | null;            // Giriş yapan kullanıcının bilgileri
  accessToken: string | null;       // JWT erişim token'ı (yalnızca bellekte)
  logoutFailed: boolean;
  isLoading: boolean;               // İşlem devam ediyor mu
  initialize: () => Promise<void>;  // Mevcut oturumu çerezden geri yükle
  login: (identifier: string, password: string) => Promise<void>;
  register: (input: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (input: UpdateMeInput) => Promise<void>;
  changePassword: (input: ChangePasswordInput) => Promise<void>;
  setUser: (user: AuthUser) => void;          // Sunucudan dönen güncel kullanıcıyı yaz
  setSession: (data: AuthResponse) => void;  // Token ve kullanıcı bilgilerini ayarla
  clear: () => void;                          // Oturum verilerini temizle
}

type PersistedAuth = Pick<AuthState, 'user'>;

// Only the user is kept in localStorage, so a reload knows that there is a session to
// restore. No token is stored there, where any script on the page could read it: the
// access token stays in memory and the refresh token in an HttpOnly cookie.
// Version 0 stored both tokens. Those sessions have no cookie and cannot be restored.
export const authPersistOptions: PersistOptions<AuthState, PersistedAuth> = {
  name: 'cp-auth', // localStorage anahtarı
  version: 1,
  partialize: (s) => ({ user: s.user }),
  migrate: (persisted, version) =>
    version < 1 ? { user: null } : (persisted as PersistedAuth),
};

// Zustand ile oluşturulmuş merkezi kimlik doğrulama store'u
export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      isLoading: false,
      logoutFailed: false,

      // Oturum bilgilerini (kullanıcı + access token) store'a kaydet
      setSession: (data) => set({ user: data.user, accessToken: data.accessToken, logoutFailed: false }),

      // Tüm oturum verilerini temizle (çıkış veya token geçersizliğinde)
      clear: () => set({ user: null, accessToken: null }),

      // Uygulama ilk yüklendiğinde oturumu çerezdeki refresh token ile geri yükler.
      // The answer carries the current user too. A failed refresh clears the session.
      initialize: async () => {
        if (!get().user || get().accessToken) return;
        await refreshSession();
      },

      // E-posta/kullanıcı adı ve şifre ile giriş yap
      login: async (identifier, password) => {
        set({ isLoading: true });
        try {
          const data = await afterRefresh(() => authApi.login(identifier, password));
          get().setSession(data);
        } finally {
          set({ isLoading: false });
        }
      },

      // Yeni kullanıcı kaydı başlat. No login: the account must verify its email first.
      register: async (input) => {
        set({ isLoading: true });
        try {
          await authApi.register(input);
        } finally {
          set({ isLoading: false });
        }
      },

      // Çıkış yap - sunucuda refresh token'ı geçersiz kıl, çerezi sildir ve yerel verileri temizle
      logout: async () => {
        try {
          await afterRefresh(() => authApi.logout());
        } catch {
          set({ logoutFailed: true });
        } finally {
          get().clear();
        }
      },

      // Kullanıcı profil bilgilerini güncelle ve store'daki kullanıcıyı yenile
      updateProfile: async (input) => {
        const updated = await usersApi.updateMe(input);
        set({ user: updated });
      },

      // Updates the password and keeps this tab signed in with the fresh session.
      changePassword: (input) => replaceSession((config) => usersApi.changePassword(input, config)),

      // Sunucudan dönen güncel kullanıcıyı doğrudan yaz (örn. avatar yükleme sonrası)
      setUser: (user) => set({ user }),
    }),
    authPersistOptions,
  ),
);

// Önceki markalardan (SineFiles, CineReviews) kalan eski oturum anahtarlarını
// temizle; içlerindeki token'lar eski issuer ile imzalandığından kullanılamaz.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== authPersistOptions.name && event.key !== null) return;
    const id = useAuthStore.getState().user?.id;
    if (!id) {
      // Take over a session started in another tab. The next write of this tab would
      // otherwise store its missing user and sign the other tab out.
      void useAuthStore.persist.rehydrate();
      return;
    }
    // Read the latest value because several tabs can write in quick succession.
    const saved = window.localStorage.getItem(authPersistOptions.name);
    try {
      if (saved && JSON.parse(saved)?.state?.user?.id === id) return;
    } catch {
      window.localStorage.removeItem(authPersistOptions.name);
    }
    window.location.reload();
  });
  window.localStorage.removeItem('sf-auth');
  window.localStorage.removeItem('cr-auth');
}
