import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { GOOGLE_CLIENT_ID } from '../../lib/env';
import { AuthApiError, loginWithCredential } from '../../services/auth';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/en';

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (options: { client_id: string; callback: (response: { credential?: string }) => void; ux_mode?: string }) => void;
          renderButton: (element: HTMLElement, options: { theme?: string; size?: string; text?: string; locale?: string }) => void;
        };
      };
    };
  }
}

let gisLoader: Promise<void> | null = null;
const loadGoogleIdentity = (): Promise<void> => {
  if (window.google?.accounts?.id) return Promise.resolve();
  gisLoader ??= new Promise<void>((resolveGis, rejectGis) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolveGis();
    script.onerror = () => rejectGis(new Error('Google Identity Services failed to load.'));
    document.head.appendChild(script);
  });
  return gisLoader;
};

/** Owner-only entry gate: Google Sign-In → gateway verifies ID token + OWNER_EMAIL. */
export function LoginScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const { t, locale } = useI18n();
  const buttonRef = useRef<HTMLDivElement>(null);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || !buttonRef.current) return;
    let cancelled = false;
    loadGoogleIdentity()
      .then(() => {
        if (cancelled || !buttonRef.current) return;
        window.google!.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: async (response) => {
            if (!response.credential) {
              setErrorKey('login.error.retry');
              return;
            }
            try {
              await loginWithCredential(response.credential);
              if (!cancelled) onAuthenticated();
            } catch (error) {
              if (cancelled) return;
              const code = error instanceof AuthApiError ? error.code : '';
              setErrorKey(code === 'auth_not_configured' ? 'login.error.notConfigured' : code === 'forbidden' ? 'login.error.notOwner' : 'login.error.retry');
            } finally {
              if (!cancelled) setBusy(false);
            }
          },
        });
        window.google!.accounts.id.renderButton(buttonRef.current, {
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          locale: locale === 'sq' ? 'sq' : 'en',
        });
      })
      .catch(() => !cancelled && setErrorKey('login.error.retry'));
    return () => {
      cancelled = true;
    };
  }, [onAuthenticated, locale]);

  return (
    <div className="login-wrap">
      <div className="panel login-card">
        <div className="login-mark">
          <ShieldCheck size={20} />
        </div>
        <span className="label">{t('login.title')}</span>
        <h2>{t('login.subtitle')}</h2>
        <p className="muted">{t('login.hint')}</p>
        {!GOOGLE_CLIENT_ID && <div className="login-notice">{t('login.error.notConfigured')}</div>}
        <div ref={buttonRef} />
        {busy && <p className="muted">…</p>}
        {errorKey && <div className="login-notice error">{t(errorKey)}</div>}
      </div>
    </div>
  );
}
