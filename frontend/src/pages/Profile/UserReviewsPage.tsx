import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { flattenPages, getNextPageParam, PAGE_SIZE } from '@/lib/pagination';
import { useTranslation } from 'react-i18next';
import { usersApi } from '@/api/users.api';
import { ReviewListItem } from './ReviewListItem';

// Bir kullanıcının yazdığı tüm incelemeleri gösteren ayrı sayfa.
// Profil sayfasındaki "daha fazla göster" bağlantısıyla açılır.
export default function UserReviewsPage() {
  const { username = '' } = useParams();
  const { t } = useTranslation();

  const query = useInfiniteQuery({
    queryKey: ['userReviews', username, 'infinite'],
    queryFn: ({ pageParam }) => usersApi.reviews(username, PAGE_SIZE, pageParam),
    enabled: Boolean(username),
    initialPageParam: 1,
    getNextPageParam,
  });

  if (query.isLoading) {
    return <div className="card h-64 animate-pulse" />;
  }

  if (query.isError && !query.data) {
    return <div className="card text-center text-ink-muted">{t('discover.error')}</div>;
  }

  const reviews = flattenPages(query.data?.pages ?? []);

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">{t('userReviews.allTitle')}</h1>
          <Link to={`/u/${username}`} className="text-sm text-ink-muted hover:text-accent">
            @{username}
          </Link>
        </div>
        <Link to={`/u/${username}`} className="btn-outline px-3 py-1 text-xs">
          {t('userReviews.backToProfile')}
        </Link>
      </header>

      <section className="card">
        {reviews.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('userReviews.empty')}</p>
        ) : (
          <ul className="space-y-4">
            {reviews.map((review) => (
              <ReviewListItem key={review.id} review={review} />
            ))}
          </ul>
        )}
        {query.hasNextPage && (
          <div className="mt-6 text-center">
            {query.isFetchNextPageError && <p role="alert">{t('discover.error')}</p>}
            <button
              type="button"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetching}
              className="btn-outline px-6 py-2 text-sm disabled:opacity-60"
            >
              {query.isFetchingNextPage ? t('home.loading') : t('discover.loadMore')}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
