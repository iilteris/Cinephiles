import { Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AppProviders } from './providers';
import { AppRouter } from './router';
import { useAuthStore } from '@/features/auth/authStore';

// Kept out of App: waiting for the translations there would delay restoring the session.
function LogoutFailedNotice() {
  const { t } = useTranslation();
  return (
    <p role="alert" className="bg-surface-muted p-3 text-center text-ink">
      {t('auth.logoutFailed')}
    </p>
  );
}

// Uygulamanın kök bileşeni
// İlk yüklemede mevcut oturumu refresh token çereziyle geri yükler
// Provider'lar ve Router'ı sarmalayarak uygulamayı oluşturur
export function App() {
  // Zustand store'dan oturum başlatma fonksiyonunu al
  const logoutFailed = useAuthStore((s) => s.logoutFailed);
  const initialize = useAuthStore((s) => s.initialize);

  // Bileşen mount olduğunda oturum durumunu kontrol et
  useEffect(() => {
    void initialize();
  }, [initialize]);

  return (
    <AppProviders>
      {logoutFailed && (
        <Suspense fallback={null}>
          <LogoutFailedNotice />
        </Suspense>
      )}
      <AppRouter />
    </AppProviders>
  );
}
