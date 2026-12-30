import { z } from 'zod';
import { usernameSchema } from '../../utils/username.js';
import { fitsBcrypt } from '../../utils/password.js';

const newPassword = z
  .string()
  .min(8, 'Şifre en az 8 karakter')
  .refine(fitsBcrypt, 'Şifre çok uzun');

// Kullanıcı kayıt (register) işlemi için giriş verisi doğrulama şeması.
export const registerSchema = z.object({
  email: z.string().email('Geçerli bir e-posta gerekli'),
  username: usernameSchema,
  password: newPassword,
  displayName: z.string().min(1).max(64).optional(),
});

// Kullanıcı giriş (login) işlemi için giriş verisi doğrulama şeması.
// Upper bounds keep oversized input away from the database and bcrypt (which reads 72
// bytes at most anyway).
export const loginSchema = z.object({
  identifier: z.string().min(1, 'E-posta veya kullanıcı adı gerekli').max(254),
  password: z.string().min(1, 'Şifre gerekli').max(1024),
});

// E-posta doğrulama: e-postayla gelen token.
// Links carry 32 random bytes as hex, so nothing else needs a database lookup.
export const verifyEmailSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/, 'Doğrulama bağlantısı geçersiz'),
});

// Şifre sıfırlama talebi: yalnızca e-posta adresi.
export const forgotPasswordSchema = z.object({
  email: z.string().email('Geçerli bir e-posta gerekli'),
});

// Şifre sıfırlama: e-postayla gelen token + yeni şifre.
export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Sıfırlama kodu gerekli'),
  password: newPassword,
});

// Zod şemalarından TypeScript tiplerinin çıkarılması
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
