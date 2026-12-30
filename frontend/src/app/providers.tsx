import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LinkToken, readLinkToken } from '@/features/auth/useLinkToken';
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/features/auth/authStore';
import { useEffect, useState, type PropsWithChildren } from 'react';

// Tüm uygulamayı saran üst düzey Provider bileşeni
// React Query (veri çekme/cache) ve React Router (sayfa yönlendirme) sağlayıcılarını içerir
export function AppProviders({ children }: PropsWithChildren) {
  const scope = useAuthStore((s) => s.user ? s.user.id + ':' + s.user.role : 'guest');
  return (
    <BrowserRouter>
      <EmailLink>
        <SessionQueries key={scope}>{children}</SessionQueries>
      </EmailLink>
    </BrowserRouter>
  );
}

// Keep the link above the session boundary so an expired session cannot erase it.
function EmailLink({ children }: PropsWithChildren) {
  const { pathname, hash, search } = useLocation();
  const navigate = useNavigate();
  const [link, setLink] = useState<{ path: string; token: string } | null>(null);
  const incoming = pathname === '/verify-email' || pathname === '/reset-password'
    ? readLinkToken(hash, search)
    : null;
  useEffect(() => {
    if (incoming) {
      // Keep the same object for the same link. A new one on every run renders again before
      // the router has removed the token from the address, and that never ends.
      setLink((prev) =>
        prev?.path === pathname && prev.token === incoming ? prev : { path: pathname, token: incoming },
      );
      navigate(pathname, { replace: true });
    } else if (link && link.path !== pathname) {
      setLink(null);
    }
  }, [incoming, link, pathname, navigate]);
  const token = incoming ?? (link?.path === pathname ? link.token : null);
  return <LinkToken.Provider value={token}>{children}</LinkToken.Provider>;
}

// Give each account its own client. Late mutations can only update the retired client.
function SessionQueries({ children }: PropsWithChildren) {
  // QueryClient'ı lazy olarak oluştur (her renderda yeniden oluşmasını engelle)
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,          // Veriler 60 saniye boyunca "taze" kabul edilir
            refetchOnWindowFocus: false, // Pencere odağı değiştiğinde yeniden sorgu atma
            retry: 1,                   // Başarısız sorgularda en fazla 1 kez tekrar dene
          },
        },
      }),
  );

  useEffect(() => () => queryClient.clear(), [queryClient]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
