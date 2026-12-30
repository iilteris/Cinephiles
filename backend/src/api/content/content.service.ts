import type { ContentType } from '@prisma/client';
import { prisma } from '../../config/db.js';
import * as tmdb from '../../services/tmdb.service.js';

// TMDB türünü (movie/tv) veritabanındaki ContentType enum'una dönüştürür
const tmdbToPrisma = (t: tmdb.TmdbType): ContentType => (t === 'movie' ? 'MOVIE' : 'TV');

const CONTENT_LANGUAGE: tmdb.Lang = 'tr-TR';

// Belirli bir TMDB ID için içerik detayını getirir.
// İçeriğin minimal bir kopyasını kendi veritabanımızda (Content tablosu) günceller veya oluşturur.
// Kendi topluluğumuzun (platformdaki kullanıcıların) ortalama puanını (communityRating) sonuca ekler.
export async function getDetail(
  type: tmdb.TmdbType,
  tmdbId: number,
  language: tmdb.Lang,
  region = 'TR',
) {
  const requested = tmdb.detail(type, tmdbId, language, region);
  // Only the shared row needs the second request, so its failure must not fail the page
  const [localized, shared] = await Promise.all([
    requested,
    language === CONTENT_LANGUAGE
      ? requested
      : tmdb.detail(type, tmdbId, CONTENT_LANGUAGE, region).catch(() => null),
  ]);
  const detail = shared ?? localized;

  // Lists share this row across visitors. Without the fixed language an existing row
  // stays as it is, and a new one is corrected by a later visit.
  const content = await prisma.content.upsert({
    where: { tmdbId_type: { tmdbId, type: tmdbToPrisma(type) } },
    create: {
      tmdbId,
      type: tmdbToPrisma(type),
      title: detail.title,
      originalTitle: detail.originalTitle,
      overview: detail.overview,
      posterPath: detail.posterPath,
      backdropPath: detail.backdropPath,
      releaseDate: detail.releaseDate ? new Date(detail.releaseDate) : null,
      genres: detail.genres.map((g) => g.id),
      tmdbRating: detail.voteAverage,
      popularity: detail.popularity,
    },
    update: shared ? {
      title: detail.title,
      originalTitle: detail.originalTitle,
      overview: detail.overview,
      posterPath: detail.posterPath,
      backdropPath: detail.backdropPath,
      releaseDate: detail.releaseDate ? new Date(detail.releaseDate) : null,
      genres: detail.genres.map((g) => g.id),
      tmdbRating: detail.voteAverage,
      popularity: detail.popularity,
      cachedAt: new Date(),
    } : {},
  });

  // Topluluk ortalaması (sistem genelinde Review tablosu)
  const agg = await prisma.review.aggregate({
    where: { contentId: content.id },
    _avg: { rating: true },
    _count: true,
  });

  return {
    ...localized,
    contentId: content.id,
    communityRating: agg._avg.rating ?? null,
    communityReviewCount: agg._count,
  };
}
