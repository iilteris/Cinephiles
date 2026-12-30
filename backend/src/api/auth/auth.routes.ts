import { Router } from 'express';
import {
  forgotPasswordHandler,
  loginHandler,
  logoutHandler,
  refreshHandler,
  registerHandler,
  resetPasswordHandler,
  verifyEmailHandler,
} from './auth.controller.js';
import { validate } from '../../middleware/validate.middleware.js';
import { authRateLimiter } from '../../middleware/rateLimit.middleware.js';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.validator.js';
import { requireCsrfHeader } from './refreshCookie.js';

export const authRouter = Router();

// Login, refresh and logout set or read the refresh token cookie, so they require the
// CSRF header first. Register requires it too, which keeps plain HTML forms on other
// sites from signing people up.

// Kayıt olma endpoint'i. Doğrulama ve rate limit (hız sınırlandırması) içerir.
authRouter.post(
  '/register',
  requireCsrfHeader,
  authRateLimiter,
  validate(registerSchema),
  registerHandler,
);

// Giriş yapma endpoint'i. Doğrulama ve rate limit içerir.
authRouter.post('/login', requireCsrfHeader, authRateLimiter, validate(loginSchema), loginHandler);

// Token yenileme endpoint'i. Token gövdeden değil, HttpOnly çerezden okunur.
authRouter.post('/refresh', requireCsrfHeader, refreshHandler);

// Çıkış yapma endpoint'i.
authRouter.post('/logout', requireCsrfHeader, logoutHandler);

// E-posta doğrulama bağlantısı. Token deneme saldırılarına karşı rate limit içerir.
authRouter.post('/verify-email', authRateLimiter, validate(verifyEmailSchema), verifyEmailHandler);

// Şifre sıfırlama bağlantısı talebi. Kötüye kullanımı sınırlamak için rate limit içerir.
authRouter.post(
  '/forgot-password',
  authRateLimiter,
  validate(forgotPasswordSchema),
  forgotPasswordHandler,
);

// Token ile yeni şifre belirleme. Token deneme saldırılarına karşı rate limit içerir.
authRouter.post(
  '/reset-password',
  authRateLimiter,
  validate(resetPasswordSchema),
  resetPasswordHandler,
);
