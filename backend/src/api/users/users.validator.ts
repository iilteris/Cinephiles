import { z } from 'zod';
import { usernameSchema } from '../../utils/username.js';
import { langParam, limitParam, pageParam } from '../../utils/querySchemas.js';
import { fitsBcrypt } from '../../utils/password.js';

// An omitted field stays unchanged. An explicit empty value clears it.
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((v) => (v === '' ? null : v));

// The address is repeated in every review and comment of the user, so its length is limited.
const optionalUrl = z
  .string()
  .max(2048, 'URL en fazla 2048 karakter olabilir')
  .optional()
  .transform((v) => (v === '' ? null : v))
  .refine((v) => v == null || /^https?:\/\//i.test(v), 'Geçerli bir URL girin');

// Favori içerik öğesi: TMDB referansı (tmdbId + tür)
const favoriteContentItem = z.object({
  tmdbId: z.number().int().positive(),
  type: z.enum(['movie', 'tv']),
});

// Profil bilgilerini güncelleme şeması. Tüm alanlar opsiyoneldir; yeni şifre burada yok.
export const updateMeSchema = z.object({
  displayName: optionalText(64),
  bio: optionalText(280),
  location: optionalText(100),
  avatarUrl: optionalUrl,
  language: z.enum(['TR', 'EN']).optional(),
  email: z.string().email('Geçerli bir e-posta girin').optional(),
  // Required by the service only when the email changes; never stored
  currentPassword: z.string().optional(),
  username: usernameSchema.optional(),
  // Profilde öne çıkarılan favoriler (en fazla 4 içerik; oyuncu/yönetmen TMDB id'si).
  // null göndermek ilgili favoriyi temizler.
  favoriteContent: z.array(favoriteContentItem).max(4).optional(),
  favoriteActorId: z.number().int().positive().nullable().optional(),
  favoriteDirectorId: z.number().int().positive().nullable().optional(),
});

// Şifre değiştirme: mevcut şifre + yeni şifre + yeni şifre tekrarı
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Mevcut şifre gerekli'),
    newPassword: z
      .string()
      .min(8, 'Yeni şifre en az 8 karakter olmalı')
      .refine(fitsBcrypt, 'Yeni şifre çok uzun'),
    confirmPassword: z.string().min(1),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Şifreler eşleşmiyor',
  });

// Deleting the account needs the current password
export const deleteMeSchema = z.object({
  currentPassword: z.string().min(1, 'Mevcut şifre gerekli'),
});

// Kullanıcı araması: en az 2 karakterlik sorgu (query string'den gelir)
export const userSearchSchema = z.object({
  q: z.string().trim().min(2, 'En az 2 karakter girin').max(50),
});

export type UpdateMeInput = z.infer<typeof updateMeSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type DeleteMeInput = z.infer<typeof deleteMeSchema>;
export type UserSearchInput = z.infer<typeof userSearchSchema>;

// Profildeki favoriler: TMDB metaverisinin dili.
export const favoritesQuerySchema = z.object({ language: langParam });

// Profildeki incelemeler: sayfa boyutu.
export const userReviewsQuerySchema = z.object({
  limit: limitParam(20),
  page: pageParam,
});
export type FavoritesQuery = z.infer<typeof favoritesQuerySchema>;
export type UserReviewsQuery = z.infer<typeof userReviewsQuerySchema>;
