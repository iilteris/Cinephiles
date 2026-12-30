import { z } from 'zod';

// The server accepts up to 72 bytes: bcrypt ignores the rest. 'ş' takes two bytes.
const newPassword = z
  .string()
  .min(8, 'auth.errors.passwordShort')
  .refine((v) => new TextEncoder().encode(v).length <= 72, 'auth.errors.passwordLong');

// Giriş formu için Zod doğrulama şeması
// identifier: Kullanıcı adı veya e-posta adresi (zorunlu)
// password: Şifre (zorunlu)
export const loginSchema = z.object({
  identifier: z.string().min(1, 'auth.errors.identifierRequired'),
  password: z.string().min(1, 'auth.errors.passwordRequired'),
});

// Kayıt formu için Zod doğrulama şeması
// Tüm alanlar i18n çeviri anahtarlarıyla hata mesajları içerir
export const registerSchema = z.object({
  email: z.string().email('auth.errors.emailInvalid'),
  username: z
    .string()
    .min(3, 'auth.errors.usernameShort')
    .max(24, 'auth.errors.usernameLong')
    .regex(/^[a-z0-9_]+$/, 'auth.errors.usernamePattern')
    .refine((v) => v !== 'search', 'auth.errors.usernameReserved'),
  password: newPassword,
  displayName: z.string().min(1).max(64).optional().or(z.literal('')), // Opsiyonel görünen ad
});

// Şifre sıfırlama talebi formu
export const forgotPasswordSchema = z.object({
  email: z.string().email('auth.errors.emailInvalid'),
});

// Yeni şifre belirleme formu; iki alanın eşleştiği de doğrulanır
export const resetPasswordSchema = z
  .object({
    password: newPassword,
    confirmPassword: z.string().min(1, 'auth.errors.passwordRequired'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'auth.errors.passwordMismatch',
    path: ['confirmPassword'],
  });

// Şema tiplerinden TypeScript arayüzleri türet
export type LoginValues = z.infer<typeof loginSchema>;
export type RegisterValues = z.infer<typeof registerSchema>;
export type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
