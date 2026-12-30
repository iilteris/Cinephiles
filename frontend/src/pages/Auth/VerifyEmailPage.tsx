import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AxiosError } from 'axios';
import { useLinkToken } from '@/features/auth/useLinkToken';
import { AuthShell } from '@/components/auth/AuthShell';
import { verifyEmail } from '@/api/auth.api';
import { usersApi } from '@/api/users.api';
import { useAuthStore } from '@/features/auth/authStore';

// The link is used by a button rather than on load: mail scanners that open links
// would otherwise use it up, and a link works only once.
export default function VerifyEmailPage() {
  const { t } = useTranslation();
  const token = useLinkToken();
  const loggedIn = useAuthStore((s) => s.user !== null);
  const setUser = useAuthStore((s) => s.setUser);
  const [status, setStatus] = useState<'idle' | 'busy' | 'signup' | 'change'>('idle');
  const [serverError, setServerError] = useState<string | null>(null);

  const footer = loggedIn ? (
    <Link to="/settings" className="font-semibold text-accent hover:underline">
      {t('auth.verifyToSettings')}
    </Link>
  ) : (
    <Link to="/login" className="font-semibold text-accent hover:underline">
      {t('auth.backToLogin')}
    </Link>
  );

  if (!token) {
    return (
      <AuthShell title={t('auth.verifyTitle')} footer={footer}>
        <div className="rounded-md bg-rating-low/10 px-3 py-2 text-sm text-rating-low">
          {t('auth.verifyMissingToken')}
        </div>
      </AuthShell>
    );
  }

  if (status === 'signup' || status === 'change') {
    return (
      <AuthShell title={t('auth.verifyDoneTitle')} footer={footer}>
        <p className="text-sm leading-relaxed text-ink-muted">
          {status === 'signup' ? t('auth.verifyDoneSignup') : t('auth.verifyDoneChange')}
        </p>
      </AuthShell>
    );
  }

  const onVerify = async () => {
    setServerError(null);
    setStatus('busy');
    try {
      const { purpose } = await verifyEmail(token);
      // Show the new address right away if this browser is signed in to that account
      if (purpose === 'change' && loggedIn) {
        await usersApi
          .me()
          .then(setUser)
          .catch(() => undefined);
      }
      setStatus(purpose);
    } catch (err) {
      const message =
        err instanceof AxiosError
          ? (err.response?.data as { message?: string } | undefined)?.message
          : null;
      setServerError(message ?? t('auth.errors.unexpected'));
      setStatus('idle');
    }
  };

  return (
    <AuthShell title={t('auth.verifyTitle')} subtitle={t('auth.verifySubtitle')} footer={footer}>
      <div className="space-y-4">
        {serverError && (
          <div className="rounded-md bg-rating-low/10 px-3 py-2 text-sm text-rating-low">
            {serverError}
          </div>
        )}
        <button
          type="button"
          disabled={status === 'busy'}
          className="btn-primary w-full"
          onClick={() => void onVerify()}
        >
          {status === 'busy' ? t('auth.verifySubmitting') : t('auth.verifySubmit')}
        </button>
      </div>
    </AuthShell>
  );
}
