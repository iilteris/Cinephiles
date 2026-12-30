import type { Request, RequestHandler, Response } from 'express';
import { logger } from '../../utils/logger.js';
import { UnauthorizedError } from '../../utils/errors.js';
import * as service from './auth.service.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './refreshCookie.js';

// req.ip is undefined only when the client has already disconnected
const clientIp = (req: Request) => req.ip ?? 'unknown';

// Work such as sending email normally goes on after the answer. A Vercel function may be
// stopped once it has answered, so there the answer waits for the work.
const finishOnVercel = async (work: Promise<void>) => {
  if (process.env.VERCEL) await work;
};

// The refresh token goes into the HttpOnly cookie and never into the response body
export function sendSession(res: Response, status: number, result: service.AuthResult) {
  const { refreshToken, ...session } = result;
  setRefreshCookie(res, refreshToken);
  res.status(status).json(session);
}

// Yeni bir kullanıcı kaydı başlatır.
// Only a taken username is refused here. The rest runs after the answer, which is the
// same whether the email is registered or not, and arrives just as fast.
export const registerHandler: RequestHandler = async (req, res, next) => {
  try {
    await service.assertUsernameAvailable(req.body.username);
    await finishOnVercel(
      service
        .register(req.body)
        .catch((err: unknown) => logger.error({ err }, 'Sign-up failed')),
    );
    res.status(202).json({ message: 'Doğrulama bağlantısı için e-postanı kontrol et' });
  } catch (err) {
    next(err); // Hataları genel hata yakalayıcıya (errorHandler) yönlendir
  }
};

// E-postayla gelen bağlantıdaki token ile adresi doğrular.
export const verifyEmailHandler: RequestHandler = async (req, res, next) => {
  try {
    // The purpose lets the page say what changed
    res.json(await service.verifyEmail(req.body.token));
  } catch (err) {
    next(err);
  }
};

// Mevcut kullanıcının giriş yapmasını sağlar ve token'ları döner.
export const loginHandler: RequestHandler = async (req, res, next) => {
  try {
    sendSession(res, 200, await service.login(req.body, clientIp(req)));
  } catch (err) {
    next(err);
  }
};

// Süresi dolmuş Access token'ı çerezdeki Refresh token ile yeniler.
// A failed refresh leaves the cookie alone: when two tabs refresh at once, the one
// that loses must not delete the cookie the other has just received.
export const refreshHandler: RequestHandler = async (req, res, next) => {
  try {
    const token = readRefreshCookie(req);
    if (!token) throw new UnauthorizedError('Refresh token eksik');
    sendSession(res, 200, await service.refresh(token));
  } catch (err) {
    next(err);
  }
};

// Kullanıcı oturumunu kapatır, çerezdeki Refresh token'ı geçersiz kılar ve çerezi siler.
export const logoutHandler: RequestHandler = async (req, res, next) => {
  try {
    const token = readRefreshCookie(req);
    clearRefreshCookie(res);
    if (token) await service.logout(token);
    res.status(204).send(); // 204 No Content döndür (İçerik yok, başarılı)
  } catch (err) {
    next(err);
  }
};

// Şifre sıfırlama bağlantısı gönderir.
// E-posta kayıtlı olmasa bile aynı yanıt döner (kullanıcı varlığı sızdırılmaz).
// The work continues after the answer: waiting for it would make the answer slower
// for registered addresses and reveal them.
export const forgotPasswordHandler: RequestHandler = async (req, res) => {
  await finishOnVercel(
    service
      .requestPasswordReset(req.body.email)
      .catch((err: unknown) => logger.error({ err }, 'Password reset request failed')),
  );
  res.status(202).json({ message: 'Bağlantı gönderildi' }); // 202 Accepted
};

// E-postayla gelen token ile yeni şifreyi belirler.
export const resetPasswordHandler: RequestHandler = async (req, res, next) => {
  try {
    await service.resetPassword(req.body.token, req.body.password, clientIp(req));
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};
