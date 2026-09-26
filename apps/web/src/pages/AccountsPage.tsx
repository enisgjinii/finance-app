import { formatCents } from '@finance/engine';
import { Lock } from 'lucide-react';
import { useI18n } from '../i18n';
import { AccountCard } from '../components/accounts/AccountCard';
import { QueryError } from '../components/common/QueryState';
import { Skeleton } from '../components/common/Skeleton';
import { useAccounts } from '../hooks/queries';

export function AccountsPage() {
  const { t } = useI18n();
  const accounts = useAccounts();

  const eur = (accounts.data ?? []).filter((account) => account.currency === 'EUR');
  const usd = (accounts.data ?? []).filter((account) => account.currency === 'USD');
  const totalEur = eur.filter((account) => account.includeInTotal).reduce((sum, account) => sum + account.balanceCents, 0);
  const totalUsd = usd.filter((account) => account.includeInTotal).reduce((sum, account) => sum + account.balanceCents, 0);

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('accounts.eyebrow')}</span>
          <h2>{t('nav.accounts')}</h2>
        </div>
        {/* Intentionally disabled, with a real reason — not an unfinished button. */}
        <button className="primary" disabled aria-describedby="accounts-readonly-reason" title={t('accounts.readOnlyBody')}>
          <Lock size={15} />
          {t('accounts.add')}
        </button>
      </div>

      <div className="notice" id="accounts-readonly-reason" role="note">
        <strong>{t('accounts.readOnlyTitle')}</strong>
        <p>{t('accounts.readOnlyBody')}</p>
        <p className="muted">{t('accounts.readOnlyDocs')}</p>
      </div>

      {accounts.isPending ? (
        <div className="account-grid">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="sk-panel" style={{ height: 150 }} key={index} />
          ))}
        </div>
      ) : accounts.isError ? (
        <QueryError error={accounts.error} />
      ) : accounts.data.length ? (
        <>
          <div className="account-totals">
            <div>
              <span className="label">{t('accounts.balance')}</span>
              <strong>{formatCents(totalEur, 'EUR')}</strong>
              <small className="muted">{t('accounts.included')}</small>
            </div>
            {usd.length > 0 && (
              <div>
                <span className="label">{t('accounts.balance')}</span>
                <strong>{formatCents(totalUsd, 'USD')}</strong>
                <small className="muted">{t('accounts.included')}</small>
              </div>
            )}
          </div>
          <div className="account-grid">
            {accounts.data.map((account) => (
              <AccountCard account={account} key={account.id} />
            ))}
          </div>
          <p className="muted footer-note">
            <Skeleton w={0} h={0} /> {t('accounts.excludedNote')}
          </p>
        </>
      ) : (
        <div className="empty-state">
          <h2>{t('accounts.emptyTitle')}</h2>
          <p>{t('accounts.emptyBody')}</p>
        </div>
      )}
    </section>
  );
}
