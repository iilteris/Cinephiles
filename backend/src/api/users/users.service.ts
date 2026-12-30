import { resolveOpenReports } from '../../services/reports.service.js';
import { lockAccount } from '../../services/accountLock.service.js';
import { changeAccount } from '../../services/adminGuard.service.js';
import { isBlocked, lockUserPair } from '../../services/block.service.js';
import { Prisma } from '@prisma/client';

import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { confirmPassword } from '../../services/attemptLimit.service.js';
import { logger } from '../../utils/logger.js';
import { issueTokens, requestEmailChange } from '../auth/auth.service.js';
import { removeAvatarFile, removeAvatarFiles } from '../../services/avatarFiles.service.js';
import { hashPassword } from '../../utils/password.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import * as tmdb from '../../services/tmdb.service.js';
import { listReviewsByUser } from '../reviews/reviews.service.js';
import { createNotification } from '../notifications/notifications.service.js';
import type { UpdateMeInput } from './users.validator.js';

// "Kendi profilim" yanıtında dönen alanlar (passwordHash gibi hassas alanlar hariç)
const meSelect = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  bio: true,
  avatarUrl: true,
  location: true,
  language: true,
  role: true,
  favoriteContent: true,
  favoriteActorId: true,
  favoriteDirectorId: true,
  createdAt: true,
} as const;

// Oturum açmış kullanıcının kendi profil bilgilerini getirir
export async function getMe(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: meSelect });
  if (!user) throw new NotFoundError();
  return user;
}

// Kullanıcının takip ettiği son 20 kişiyi (akış "Arkadaşlarım" bölümü) döndürür
export async function getMyFollowing(userId: string) {
  const rows = await prisma.follow.findMany({
    where: { followerId: userId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      following: {
        select: { id: true, username: true, displayName: true, avatarUrl: true },
      },
    },
  });
  return rows.map((r) => r.following);
}

// Profil bilgilerini günceller (şifre hariç). Kullanıcı adı çakışırsa 409 (P2002).
// A new email needs the current password: password resets go to that address, so
// whoever changes it with a stolen access token could take over the account. It also
// changes only once the link sent to the new address is opened, and the answer does not
// say whether another account has that address.
export async function updateMe(userId: string, input: UpdateMeInput) {
  const { currentPassword, email, ...data } = input;
  let newEmail: { address: string; passwordHash: string } | null = null;

  if (email !== undefined) {
    // Login and password reset look emails up in lower case
    const wanted = email.toLowerCase();
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, passwordHash: true },
    });
    if (!user) throw new NotFoundError();
    if (wanted !== user.email.toLowerCase()) {
      if (!currentPassword) {
        throw new BadRequestError('E-postayı değiştirmek için mevcut şifreni gir');
      }
      const ok = await confirmPassword(userId, currentPassword, user.passwordHash);
      if (!ok) throw new BadRequestError('Mevcut şifre yanlış');
      newEmail = { address: wanted, passwordHash: user.passwordHash };
    }
  }

  // A new avatar URL leaves the upload it replaced unused
  const previousAvatar =
    data.avatarUrl !== undefined ? await currentAvatarFile(userId) : undefined;

  try {
    const updated = await prisma.user.update({
      where: { id: userId },
      data: data as Prisma.UserUpdateInput,
      select: meSelect,
    });
    if (previousAvatar && previousAvatar !== uploadedAvatarFile(updated.avatarUrl)) {
      await removeAvatarFile(userId, previousAvatar);
    }
    if (newEmail) {
      requestEmailChange(userId, newEmail.address, updated.language, newEmail.passwordHash).catch((err: unknown) =>
        logger.error({ err }, 'Email change request failed'),
      );
    }
    return updated;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new ConflictError('Bu kullanıcı adı zaten kullanımda.');
    }
    throw err;
  }
}

const AVATAR_URL_PREFIX = () => `${env.APP_URL}/uploads/avatars/`;

// The uploaded file an avatar URL points to, if it points to one. A query string or
// fragment does not change the file the static server sends.
export function uploadedAvatarFile(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  let parsed: URL;
  let base: URL;
  try {
    parsed = new URL(url);
    base = new URL(AVATAR_URL_PREFIX());
  } catch {
    return undefined;
  }
  if (parsed.origin !== base.origin || !parsed.pathname.startsWith(base.pathname)) {
    return undefined;
  }
  try {
    const file = decodeURIComponent(parsed.pathname.slice(base.pathname.length));
    return file && !file.includes('/') ? file : undefined;
  } catch {
    return undefined;
  }
}

async function currentAvatarFile(userId: string): Promise<string | undefined> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarUrl: true },
  });
  return uploadedAvatarFile(user?.avatarUrl);
}

// Yüklenen avatar dosyasını statik adrese çevirip kullanıcının avatarUrl'ini günceller.
// Only the upload the new one replaces is deleted: a scan of the folder could delete
// the file of another upload of the same user that is still in progress.
// The read and the update are not atomic: a PATCH /me that sends an old avatar URL at
// the same moment can leave the user's own avatar pointing to a deleted file.
export async function setAvatar(userId: string, filename: string) {
  let previous: string | undefined;
  let updated;
  try {
    previous = await currentAvatarFile(userId);
    updated = await prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: `${AVATAR_URL_PREFIX()}${filename}` },
      select: meSelect,
    });
  } catch (err) {
    // Nothing points to the new file
    await removeAvatarFile(userId, filename);
    throw err;
  }
  if (previous && previous !== filename) await removeAvatarFile(userId, previous);
  return updated;
}

// Verifies the current password, revokes existing sessions, and issues a fresh session for this tab
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new NotFoundError();
  const ok = await confirmPassword(userId, currentPassword, user.passwordHash);
  if (!ok) throw new BadRequestError('Mevcut şifre yanlış');
  const passwordHash = await hashPassword(newPassword);
  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const current = await tx.user.findUnique({ where: { id: userId } });
    if (!current || current.isSuspended || current.passwordHash !== user.passwordHash) {
      throw new ForbiddenError();
    }
    const updated = await tx.user.update({
      where: { id: userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
    const invalidate = { where: { userId, usedAt: null }, data: { usedAt: new Date() } };
    await tx.passwordResetToken.updateMany(invalidate);
    await tx.emailVerificationToken.updateMany(invalidate);
    await tx.refreshToken.updateMany({ where: { userId, revoked: false }, data: { revoked: true } });
    return issueTokens(tx, updated);
  });
}

// Hesabı kalıcı olarak siler (cascade ile inceleme/liste/yorum/takip vb. silinir)
// Asks for the current password: a stolen access token must not be enough.
export async function deleteMe(userId: string, currentPassword: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  if (!user) throw new NotFoundError();
  const ok = await confirmPassword(userId, currentPassword, user.passwordHash);
  if (!ok) throw new BadRequestError('Mevcut şifre yanlış');
  await changeAccount(userId, true, async (tx, account) => {
    if (account.passwordHash !== user.passwordHash) throw new ForbiddenError();
    await resolveOpenReports(tx, { review: { userId }, comment: { userId } });
    await tx.user.delete({ where: { id: userId } });
  });
  // The photo would otherwise stay public under /uploads
  await removeAvatarFiles(userId);
}

// Kullanıcı adına göre herkese açık profili getirir. İzleyici giriş yapmış ve başkasının
// profiline bakıyorsa, takip durumunu (isFollowing) yanıta ekler.
export async function getByUsername(username: string, viewerId?: string) {
  const user = await prisma.user.findUnique({
    where: { username },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      avatarUrl: true,
      location: true,
      createdAt: true,
      _count: { select: { reviews: true, followers: true, following: true } },
    },
  });
  if (!user) throw new NotFoundError('Kullanıcı bulunamadı');

  let isFollowing = false;
  let isBlocked = false;
  if (viewerId && viewerId !== user.id) {
    const [follow, block] = await Promise.all([
      prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: viewerId, followingId: user.id } },
        select: { id: true },
      }),
      prisma.block.findUnique({
        where: { blockerId_blockedId: { blockerId: viewerId, blockedId: user.id } },
        select: { id: true },
      }),
    ]);
    isFollowing = Boolean(follow);
    isBlocked = Boolean(block);
  }

  return { ...user, isFollowing, isBlocked };
}

// Bir kullanıcının takipçilerini ('followers') veya takip ettiklerini ('following') listeler.
// İzleyici giriş yapmışsa her satıra takip durumu (isFollowing) ve satırın izleyicinin
// kendisi olup olmadığı (isSelf) eklenir; böylece listede takip et/bırak butonu gösterilebilir.
export async function listFollows(
  username: string,
  direction: 'followers' | 'following',
  viewerId?: string,
) {
  const owner = await prisma.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!owner) throw new NotFoundError('Kullanıcı bulunamadı');

  const userSelect = {
    select: { id: true, username: true, displayName: true, avatarUrl: true },
  } as const;

  // followers: followingId = owner → follower'ları getir
  // following: followerId  = owner → following'leri getir
  const users =
    direction === 'followers'
      ? (
          await prisma.follow.findMany({
            where: { followingId: owner.id },
            orderBy: { createdAt: 'desc' },
            select: { follower: userSelect },
          })
        ).map((r) => r.follower)
      : (
          await prisma.follow.findMany({
            where: { followerId: owner.id },
            orderBy: { createdAt: 'desc' },
            select: { following: userSelect },
          })
        ).map((r) => r.following);

  // İzleyicinin bu listedeki kişileri takip durumunu tek sorguda topla (N+1 önlenir)
  let followedSet = new Set<string>();
  if (viewerId && users.length > 0) {
    const followed = await prisma.follow.findMany({
      where: { followerId: viewerId, followingId: { in: users.map((u) => u.id) } },
      select: { followingId: true },
    });
    followedSet = new Set(followed.map((f) => f.followingId));
  }

  return users.map((u) => ({
    ...u,
    isFollowing: followedSet.has(u.id),
    isSelf: u.id === viewerId,
  }));
}

// Bir kullanıcıyı takip eder. İdempotenttir: zaten takip ediliyorsa hata vermez.
export async function followUser(viewerId: string, username: string) {
  const target = await prisma.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!target) throw new NotFoundError('Kullanıcı bulunamadı');
  if (target.id === viewerId) throw new BadRequestError('Kendinizi takip edemezsiniz');

  const { count: created } = await prisma.$transaction(async (tx) => {
    await lockUserPair(tx, viewerId, target.id);
    if (await isBlocked(tx, viewerId, target.id)) {
      throw new ForbiddenError('Engelleme nedeniyle takip edilemez');
    }
    return tx.follow.createMany({
      data: [{ followerId: viewerId, followingId: target.id }],
      skipDuplicates: true,
    });
  });

  // Yalnızca yeni bir takip oluştuysa bildirim üret (tekrarlı isteklerde değil)
  if (created) {
    await createNotification({
      recipientId: target.id,
      actorId: viewerId,
      type: 'NEW_FOLLOWER',
      entityType: 'user',
      entityId: viewerId,
    });
  }

  const followerCount = await prisma.follow.count({ where: { followingId: target.id } });
  return { following: true, followerCount };
}

// Bir kullanıcının takibini bırakır. İdempotenttir: takip edilmiyorsa hata vermez.
export async function unfollowUser(viewerId: string, username: string) {
  const target = await prisma.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!target) throw new NotFoundError('Kullanıcı bulunamadı');

  await prisma.follow.deleteMany({
    where: { followerId: viewerId, followingId: target.id },
  });

  const followerCount = await prisma.follow.count({ where: { followingId: target.id } });
  return { following: false, followerCount };
}

// Bir kullanıcıyı engeller. İdempotenttir. Engelleme, iki yöndeki takip
// ilişkilerini de kaldırır (artık birbirlerini takip edemezler).
export async function blockUser(viewerId: string, username: string) {
  const target = await prisma.user.findUnique({ where: { username }, select: { id: true } });
  if (!target) throw new NotFoundError('Kullanıcı bulunamadı');
  if (target.id === viewerId) throw new BadRequestError('Kendinizi engelleyemezsiniz');

  await prisma.$transaction(async (tx) => {
    await lockUserPair(tx, viewerId, target.id);
    await tx.block.createMany({
      data: [{ blockerId: viewerId, blockedId: target.id }],
      skipDuplicates: true,
    });
    await tx.follow.deleteMany({
      where: {
        OR: [
          { followerId: viewerId, followingId: target.id },
          { followerId: target.id, followingId: viewerId },
        ],
      },
    });
  });

  return { blocked: true };
}

// Engellemeyi kaldırır. İdempotenttir.
export async function unblockUser(viewerId: string, username: string) {
  const target = await prisma.user.findUnique({ where: { username }, select: { id: true } });
  if (!target) throw new NotFoundError('Kullanıcı bulunamadı');
  await prisma.block.deleteMany({ where: { blockerId: viewerId, blockedId: target.id } });
  return { blocked: false };
}

// İzleyicinin engellediği kullanıcıları listeler (Ayarlar sayfası için).
export async function listMyBlocks(viewerId: string) {
  const rows = await prisma.block.findMany({
    where: { blockerId: viewerId },
    orderBy: { createdAt: 'desc' },
    select: {
      blocked: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  });
  return rows.map((r) => r.blocked);
}

// Favori içerik referansının şekli (DB'de Json olarak saklanır)
interface FavoriteContentRef {
  tmdbId: number;
  type: tmdb.TmdbType;
}

// Saklanan favoriteContent JSON'unu güvenli şekilde ayrıştırır (en fazla 4 öğe)
function parseFavoriteContent(value: unknown): FavoriteContentRef[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (v): v is FavoriteContentRef =>
        !!v &&
        typeof v === 'object' &&
        typeof (v as FavoriteContentRef).tmdbId === 'number' &&
        ((v as FavoriteContentRef).type === 'movie' || (v as FavoriteContentRef).type === 'tv'),
    )
    .slice(0, 4);
}

// Bir kişinin (oyuncu/yönetmen) favori kart verisini TMDB'den getirir; bulunamazsa null
async function enrichPerson(id: number | null, language: tmdb.Lang) {
  if (!id) return null;
  try {
    const p = await tmdb.person(id, language);
    return { id: p.id, name: p.name, profilePath: p.profilePath };
  } catch {
    return null;
  }
}

// Kullanıcının favorilerini TMDB metaverisiyle zenginleştirip döner.
// Profil sayfasını hafif tutmak için ana profil sorgusundan ayrı tutulur.
export async function getFavorites(username: string, language: tmdb.Lang) {
  const user = await prisma.user.findUnique({
    where: { username },
    select: { favoriteContent: true, favoriteActorId: true, favoriteDirectorId: true },
  });
  if (!user) throw new NotFoundError('Kullanıcı bulunamadı');

  const refs = parseFavoriteContent(user.favoriteContent);

  // Tüm TMDB çağrılarını paralel yap (hepsi cache'li); silinmiş öğeleri ele
  const [contentResults, actor, director] = await Promise.all([
    Promise.all(
      refs.map(async (ref) => {
        try {
          const d = await tmdb.detail(ref.type, ref.tmdbId, language);
          return {
            tmdbId: d.id,
            type: d.type,
            title: d.title,
            posterPath: d.posterPath,
            releaseDate: d.releaseDate,
            voteAverage: d.voteAverage,
          };
        } catch {
          return null;
        }
      }),
    ),
    enrichPerson(user.favoriteActorId, language),
    enrichPerson(user.favoriteDirectorId, language),
  ]);

  return {
    content: contentResults.filter((c) => c !== null),
    actor,
    director,
  };
}

// Bir kullanıcının yazdığı incelemeleri (içerik bilgisiyle) listeler
export async function getReviews(username: string, limit: number, viewerId?: string, page = 1) {
  const user = await prisma.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!user) throw new NotFoundError('Kullanıcı bulunamadı');

  return listReviewsByUser(user.id, limit, viewerId, page);
}

// İsme/kullanıcı adına göre kullanıcı araması yapar (arama çubuğu önerileri için).
// En fazla 8 sonuç; prefix eşleşenler öne, ardından takipçi sayısına göre sıralanır.
export async function searchUsers(q: string) {
  const users = await prisma.user.findMany({
    where: {
      isSuspended: false,
      OR: [
        { username: { contains: q, mode: 'insensitive' } },
        { displayName: { contains: q, mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      _count: { select: { followers: true } },
    },
    take: 8,
  });
  // Sorguyla başlayan kullanıcı adlarını öne al, ardından takipçi sayısına göre sırala
  const lower = q.toLowerCase();
  users.sort((a, b) => {
    const ap = a.username.toLowerCase().startsWith(lower) ? 0 : 1;
    const bp = b.username.toLowerCase().startsWith(lower) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return b._count.followers - a._count.followers;
  });
  return users;
}
