import { apiClient, CSRF_HEADERS } from './client';
import type { AuthResponse } from '@/types/auth';

// Login and logout set or clear the refresh token cookie, so the API wants CSRF_HEADERS
// on them. Register wants them too.

// Kayıt başlatır. Nobody is logged in: the account works once the link sent to the
// email is opened. The answer is the same whether the email is registered or not.
export async function register(input: {
  email: string;
  username: string;
  password: string;
  displayName?: string;
}): Promise<void> {
  await apiClient.post('/auth/register', input, { headers: CSRF_HEADERS });
}

// Opens the link from a verification email: creates the account of a sign-up, or
// moves an account to its new address. The answer says which.
export async function verifyEmail(token: string): Promise<{ purpose: 'signup' | 'change' }> {
  const { data } = await apiClient.post<{ purpose: 'signup' | 'change' }>('/auth/verify-email', {
    token,
  });
  return data;
}

// Kullanıcı adı veya e-posta ile giriş yapar ve oturum bilgilerini döner
export async function login(identifier: string, password: string): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>(
    '/auth/login',
    { identifier, password },
    { headers: CSRF_HEADERS },
  );
  return data;
}

// Mevcut oturumu sonlandırır: sunucu çerezdeki refresh token'ı geçersiz kılar ve çerezi siler
export async function logout(): Promise<void> {
  await apiClient.post('/auth/logout', undefined, { headers: CSRF_HEADERS });
}

// Şifre sıfırlama bağlantısı ister.
// Backend, e-posta kayıtlı olmasa da aynı yanıtı döner (kullanıcı varlığı sızdırılmaz).
export async function forgotPassword(email: string): Promise<void> {
  await apiClient.post('/auth/forgot-password', { email });
}

// E-postadaki token ile yeni şifreyi belirler.
export async function resetPassword(token: string, password: string): Promise<void> {
  await apiClient.post('/auth/reset-password', { token, password });
}
