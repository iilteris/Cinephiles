import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Prisma, type PendingSignup, type User, ListType, Visibility } from '@prisma/client';
import { prisma } from '../../config/db.js';
import { lockAccount } from '../../services/accountLock.service.js';
import { env } from '../../config/env.js';
import { hashPassword } from '../../utils/password.js';
import { logger } from '../../utils/logger.js';
import {
  REFRESH_TTL_MS,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../utils/jwt.js';
import {
  BadRequestError,
  ConflictError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../../utils/errors.js';
import {
  allowEmailChangeMail,
  allowEmailToAddress,
  allowPasswordResetEmail,
  clearLoginAttempts,
  verifyLoginPassword,
} from '../../services/attemptLimit.service.js';
import {
  sendAccountExistsNotice,
  sendEmailChangedNotice,
  sendEmailVerification,
  sendPasswordResetEmail,
  type VerificationPurpose,
} from '../../services/email.service.js';
import type { LoginInput, RegisterInput } from './auth.validator.js';

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

export interface PublicUser {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  location: string | null;
  language: 'TR' | 'EN';
  role: 'USER' | 'ADMIN';
  favoriteContent: unknown;
  favoriteActorId: number | null;
  favoriteDirectorId: number | null;
  createdAt: Date;
}

// Veritabanı User modelini güvenli PublicUser modeline dönüştürür.
function toPublic(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    location: user.location,
    language: user.language,
    role: user.role,
    favoriteContent: user.favoriteContent,
    favoriteActorId: user.favoriteActorId,
    favoriteDirectorId: user.favoriteDirectorId,
    createdAt: user.createdAt,
  };
}

// Refresh ve şifre sıfırlama token'ları veritabanında düz metin tutulmaz;
// yalnızca SHA-256 özeti saklanır.
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// A rotated token may legitimately arrive again within this time: a retried request, or
// another tab. After it, a second use means that someone else has a copy.
const ROTATION_GRACE_MS = 10_000;

// Kullanıcı için yeni Access ve Refresh token'ları oluşturur, veritabanına kaydeder.
// A login starts a new token family; a rotation stays in the family it came from.
export async function issueTokens(
  tx: Prisma.TransactionClient,
  user: User,
  familyId?: string,
): Promise<AuthResult> {
  const jti = randomUUID();
  const accessToken = signAccessToken({
    sub: user.id,
    username: user.username,
    role: user.role,
    ver: user.tokenVersion,
  });
  const refreshToken = signRefreshToken({ sub: user.id, jti });

  await tx.refreshToken.create({
    data: {
      id: jti,
      tokenHash: hashToken(refreshToken),
      familyId: familyId ?? jti,
      userId: user.id,
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });

  return { user: toPublic(user), accessToken, refreshToken };
}

const isUniqueViolation = (err: unknown): err is Prisma.PrismaClientKnownRequestError =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

// KAYIT VE E-POSTA DOĞRULAMA

const INVALID_VERIFICATION = 'Doğrulama bağlantısı geçersiz veya süresi dolmuş';

const verificationExpiry = () =>
  new Date(Date.now() + env.EMAIL_VERIFICATION_TTL_HOURS * 3_600_000);

const verificationUrl = (token: string) => `${env.WEB_APP_URL}/verify-email#token=${token}`;

// The only reason a sign-up can be refused in its answer. Usernames are public on
// profile pages, so a taken one reveals nothing; a taken email must not be revealed.
// Pending sign-ups do not count: they must leave no trace anyone could look up.
export async function assertUsernameAvailable(username: string): Promise<void> {
  const taken = await prisma.user.findUnique({
    where: { username: username.toLowerCase() },
    select: { id: true },
  });
  if (taken) throw new ConflictError('Bu kullanıcı adı zaten kullanımda');
}

/**
 * Does the work behind a sign-up, after the answer has gone out.
 *
 * Nothing it does can be seen from outside: no account is created and no username is
 * reserved until the link in the email is opened. A new address gets that link; a
 * registered address gets a notice instead, so only its owner learns that the account
 * exists. The password is hashed on both paths, so they take about as long.
 */
export async function register(input: RegisterInput): Promise<void> {
  const email = input.email.toLowerCase();
  const passwordHash = await hashPassword(input.password);
  const existing = await prisma.user.findUnique({ where: { email }, select: { language: true } });
  if (!(await allowEmailToAddress(email))) return;
  if (existing) {
    await sendAccountExistsNotice(email, existing.language);
    return;
  }

  // Expired sign-ups are not needed any more
  await prisma.pendingSignup.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  const token = randomBytes(32).toString('hex');
  const username = input.username.toLowerCase();
  await prisma.pendingSignup.create({
    data: {
      tokenHash: hashToken(token),
      email,
      username,
      passwordHash,
      displayName: input.displayName,
      expiresAt: verificationExpiry(),
    },
  });
  await sendEmailVerification(email, verificationUrl(token), 'TR', 'signup', username);
}

// Creates the account of a confirmed sign-up, with its three system lists.
async function completeSignup(pending: PendingSignup): Promise<void> {
  if (pending.expiresAt < new Date()) throw new BadRequestError(INVALID_VERIFICATION);
  try {
    await prisma.$transaction(async (tx) => {
      // Of concurrent requests with one link, only the one that deletes the row continues
      const { count } = await tx.pendingSignup.deleteMany({ where: { id: pending.id } });
      if (count !== 1) throw new BadRequestError(INVALID_VERIFICATION);
      const created = await tx.user.create({
        data: {
          email: pending.email,
          username: pending.username,
          passwordHash: pending.passwordHash,
          displayName: pending.displayName,
          emailVerified: true,
        },
      });
      // Sistem listelerini otomatik oluştur. Üçü de profilden erişilebilsin diye
      // herkese açık (profil üst kısmındaki ikonlardan ulaşılır).
      await tx.list.createMany({
        data: [
          {
            userId: created.id,
            type: ListType.WATCHED,
            title: 'Watched',
            visibility: Visibility.PUBLIC,
          },
          {
            userId: created.id,
            type: ListType.WATCHLIST,
            title: 'Watchlist',
            visibility: Visibility.PUBLIC,
          },
          {
            userId: created.id,
            type: ListType.FAVORITES,
            title: 'Favorites',
            visibility: Visibility.PUBLIC,
          },
        ],
      });
      // Other sign-ups waiting for this address can no longer succeed
      await tx.pendingSignup.deleteMany({ where: { email: pending.email } });
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // The username was taken after the sign-up was sent. It is public anyway.
    if (String(err.meta?.target ?? '').includes('username')) {
      throw new ConflictError(
        'Bu kullanıcı adı bu arada alındı. Lütfen başka bir kullanıcı adıyla yeniden kayıt ol.',
      );
    }
    throw new BadRequestError(INVALID_VERIFICATION);
  }
}

/**
 * Starts an email change; the address changes only when the link sent to it is opened.
 *
 * The caller's answer is the same either way, and so is everything it can observe
 * afterwards: earlier links are cancelled before anything else, so whether an older
 * link still works cannot show whether the address belongs to another account. When
 * it does, nothing is sent.
 */
export async function requestEmailChange(
  userId: string,
  email: string,
  language: User['language'],
  expectedPasswordHash: string,
): Promise<void> {
  const allowed = await allowEmailChangeMail(userId);
  const token = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const current = await tx.user.findUnique({ where: { id: userId } });
    if (!current || current.isSuspended || current.passwordHash !== expectedPasswordHash) return;

    await tx.emailVerificationToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (!allowed) return;
    const owner = await tx.user.findUnique({ where: { email }, select: { id: true } });
    if (owner) return;

    const raw = randomBytes(32).toString('hex');
    await tx.emailVerificationToken.create({
      data: { tokenHash: hashToken(raw), userId, email, expiresAt: verificationExpiry() },
    });
    return raw;
  });
  if (token) await sendEmailVerification(email, verificationUrl(token), language, 'change');
}

// Moves an account to the address a change link was sent to.
async function completeEmailChange(tokenHash: string): Promise<void> {
  const record = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw new BadRequestError(INVALID_VERIFICATION);
  }
  // As in resetPassword: a suspended account cannot change its credentials
  if (record.user.isSuspended) throw new UnauthorizedError('Hesap askıya alınmış');
  const previousEmail = record.user.email;

  try {
    await prisma.$transaction(async (tx) => {
      await lockAccount(tx, record.userId);
      const current = await tx.user.findUnique({ where: { id: record.userId } });
      if (!current || current.isSuspended || current.email !== previousEmail ||
          record.expiresAt < new Date()) {
        throw new BadRequestError(INVALID_VERIFICATION);
      }
      // As with reset links: of concurrent requests with one link, only the first counts
      const { count } = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (count !== 1) throw new BadRequestError(INVALID_VERIFICATION);
      await tx.user.update({
        where: { id: record.userId },
        data: { email: record.email, emailVerified: true },
      });
      // Reset links already sent to the previous address must stop working
      await tx.passwordResetToken.updateMany({
        where: { userId: record.userId, usedAt: null },
        data: { usedAt: new Date() },
      });
    });
  } catch (err) {
    // Another account took the address after the link was sent
    if (isUniqueViolation(err)) throw new BadRequestError(INVALID_VERIFICATION);
    throw err;
  }
  // Tells the previous address about the change, so a takeover does not go unnoticed
  await sendEmailChangedNotice(previousEmail, record.user.language);
}

export type VerificationResult = { purpose: VerificationPurpose };

// Opens the link from a verification email: creates the account of a sign-up, or moves
// an account to its new address.
export async function verifyEmail(token: string): Promise<VerificationResult> {
  const tokenHash = hashToken(token);
  const pending = await prisma.pendingSignup.findUnique({ where: { tokenHash } });
  if (pending) {
    await completeSignup(pending);
    return { purpose: 'signup' };
  }
  await completeEmailChange(tokenHash);
  return { purpose: 'change' };
}

// Kullanıcı girişi yapar ve yeni token'ları döner.
export async function login(input: LoginInput, ip: string): Promise<AuthResult> {
  const identifier = input.identifier.toLowerCase();
  const user = await prisma.user.findFirst({
    where: { OR: [{ email: identifier }, { username: identifier }] },
  });
  // Failed and blocked attempts are logged so that guessing shows up. The typed name is
  // left out: people sometimes type their password into that field.
  const attempt = { userId: user?.id ?? null, ip };
  let ok: boolean;
  try {
    ok = await verifyLoginPassword({
      account: user?.id ?? identifier,
      ip,
      plain: input.password,
      hash: user?.passwordHash ?? null,
    });
  } catch (err) {
    if (err instanceof TooManyRequestsError) {
      logger.warn(attempt, 'Login blocked after too many wrong passwords');
    }
    throw err;
  }
  if (!user || !ok) {
    logger.warn(attempt, 'Failed login');
    throw new UnauthorizedError('Geçersiz kullanıcı adı veya şifre');
  }
  // Only after the password check: otherwise anyone could probe for suspended accounts
  if (user.isSuspended) throw new UnauthorizedError('Hesap askıya alınmış');

  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, user.id);
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current || current.isSuspended || current.passwordHash !== user.passwordHash ||
        (current.email !== identifier && current.username !== identifier)) {
      throw new UnauthorizedError('Geçersiz kullanıcı adı veya şifre');
    }
    const expired = { where: { userId: current.id, expiresAt: { lt: new Date() } } };
    await tx.refreshToken.deleteMany(expired);
    await tx.passwordResetToken.deleteMany(expired);
    await tx.emailVerificationToken.deleteMany(expired);
    return issueTokens(tx, current);
  });
}

// Mevcut bir Refresh token'ı kullanarak yeni token seti üretir (Token Rotation).
export async function refresh(token: string): Promise<AuthResult> {
  const payload = verifyRefreshToken(token);
  const result = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, payload.sub);
    const now = new Date();
    const stored = await tx.refreshToken.findUnique({ where: { id: payload.jti } });
    if (!stored || stored.tokenHash !== hashToken(token) || stored.expiresAt < now) {
      throw new UnauthorizedError('Refresh token geçersiz');
    }
    if (stored.revoked) {
      if (!stored.rotatedAt) return null;
      if (now.getTime() - stored.rotatedAt.getTime() > ROTATION_GRACE_MS) {
        // Reuse: the thief and the owner cannot be told apart, so both must log in again
        await tx.refreshToken.updateMany({
          where: { familyId: stored.familyId, revoked: false },
          data: { revoked: true },
        });
        logger.warn({ userId: stored.userId }, 'Rotated refresh token reused, session revoked');
        // The family revocation must commit before the rejection reaches the caller.
        return null;
      }
      // Within the grace period: allow a retry or second tab only while the session is still live.
      const live = await tx.refreshToken.findFirst({
        where: { familyId: stored.familyId, revoked: false, expiresAt: { gt: now } },
        select: { id: true },
      });
      if (!live) return null;
    }

    const user = await tx.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.isSuspended) throw new UnauthorizedError('Kullanıcı bulunamadı');

    if (!stored.revoked) {
      // rotation: eski jti'yi iptal et, yenisini ver
      // The check above can be stale: of concurrent requests with the same token, only
      // the one whose conditional update changes the row may continue.
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revoked: false },
        data: { revoked: true, rotatedAt: now },
      });
      if (count !== 1) throw new UnauthorizedError('Refresh token geçersiz');
      // The grace period can leave a second live token in the session. A browser keeps only
      // one, so the other is unused or a copy: it counts as rotated too, and using it after
      // the grace period ends the session.
      await tx.refreshToken.updateMany({
        where: { familyId: stored.familyId, revoked: false },
        data: { revoked: true, rotatedAt: now },
      });
    }

    await tx.refreshToken.deleteMany({
      where: { userId: user.id, expiresAt: { lt: now } },
    });
    return issueTokens(tx, user, stored.familyId);
  });
  if (!result) throw new UnauthorizedError('Refresh token geçersiz');
  return result;
}

// Kullanıcı çıkışı yapar: token'ın ait olduğu oturumu (token ailesini) geçersiz kılar.
// The whole family, because a refresh that was still running when the user logged out
// may already have rotated this token into one the browser has not seen yet.
export async function logout(token: string): Promise<void> {
  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch (err) {
    if (err instanceof UnauthorizedError) return;
    throw err;
  }
  await prisma.$transaction(async (tx) => {
    await lockAccount(tx, payload.sub);
    const stored = await tx.refreshToken.findUnique({ where: { id: payload.jti } });
    if (!stored || stored.tokenHash !== hashToken(token)) return;
    await tx.refreshToken.updateMany({
      where: { familyId: stored.familyId, revoked: false },
      data: { revoked: true },
    });
  });
}

// ŞİFRE SIFIRLAMA

/**
 * Şifre sıfırlama talebi oluşturur ve kullanıcıya e-posta gönderir.
 *
 * E-postanın kayıtlı olup olmadığı dışarıya sızdırılmaz: adres bulunamasa da
 * fonksiyon sessizce başarılı döner (kullanıcı sayımı / enumeration önlemi).
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  // Askıya alınmış hesaplar için de sıfırlama akışı başlatılmaz
  if (!user || user.isSuspended) return;
  if (!(await allowPasswordResetEmail(user.id))) return;

  const token = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, user.id);
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current || current.isSuspended || current.email !== user.email ||
        current.passwordHash !== user.passwordHash) return;

    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    const raw = randomBytes(32).toString('hex');
    await tx.passwordResetToken.create({
      data: {
        tokenHash: hashToken(raw),
        userId: user.id,
        expiresAt: new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60_000),
      },
    });
    return raw;
  });
  if (!token) return;
  const resetUrl = `${env.WEB_APP_URL}/reset-password#token=${token}`;
  await sendPasswordResetEmail(user.email, resetUrl, user.language);
}

/**
 * Sıfırlama token'ı ile yeni şifreyi belirler.
 *
 * Başarılı sıfırlamada kullanıcının tüm refresh token'ları iptal edilir:
 * hesabı ele geçiren taraf varsa açık oturumu da kapanır.
 */
export async function resetPassword(token: string, password: string, ip: string): Promise<void> {
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw new BadRequestError('Sıfırlama bağlantısı geçersiz veya süresi dolmuş');
  }
  if (record.user.isSuspended) throw new UnauthorizedError('Hesap askıya alınmış');

  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    await lockAccount(tx, record.userId);
    const current = await tx.user.findUnique({ where: { id: record.userId } });
    if (!current || current.isSuspended || current.email !== record.user.email ||
        record.expiresAt < new Date()) {
      throw new BadRequestError('Sıfırlama bağlantısı geçersiz veya süresi dolmuş');
    }
    // As in refresh: of concurrent requests with one link, only the first may continue
    const { count } = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count !== 1) {
      throw new BadRequestError('Sıfırlama bağlantısı geçersiz veya süresi dolmuş');
    }
    // Invalidate any other links issued before account locking was introduced.
    await tx.passwordResetToken.updateMany({
      where: { userId: record.userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    // The link went to the account's address, so opening it also verifies that address
    await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash, emailVerified: true, tokenVersion: { increment: 1 } },
    });
    // Şifre değişti: mevcut tüm oturumlar düşürülür
    await tx.refreshToken.updateMany({
      where: { userId: record.userId, revoked: false },
      data: { revoked: true },
    });
    // So is an email change someone else may have started with the old password
    await tx.emailVerificationToken.updateMany({
      where: { userId: record.userId, usedAt: null },
      data: { usedAt: new Date() },
    });
  });
  await clearLoginAttempts(record.userId, ip);
}
