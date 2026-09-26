import { Plus } from 'lucide-react';
import type { PageProps } from '../app/router';
import { useAccounts } from '../hooks/queries';
import { AccountCard } from '../components/accounts/AccountCard';
import { QueryError } from '../components/common/QueryState';
import { useI18n } from '../i18n';

export function AccountsPage({ notify }: PageProps) {
  const { t } = useI18n();
  const accounts = useAccounts();

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('accounts.eyebrow')}</span>
          <h2>{t('nav.accounts')}</h2>
        </div>
        <button className="primary" onClick={() => notify(t('toast.phaseLocked'))}>
          <Plus size={17} />
          {t('accounts.add')}
        </button>
      </div>
      {accounts.isPending ? (
        <div className="account-grid">
          {Array.from({ length: 6 }, (_, i) => (
            <div className="sk-panel" style={{ height: 150 }} key={i} />
          ))}
        </div>
      ) : accounts.isError ? (
        <QueryError error={accounts.error} />
      ) : accounts.data.length ? (
        <div className="account-grid">
          {accounts.data.map((account) => (
            <AccountCard account={account} key={account.id} />
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <h2>{t('accounts.emptyTitle')}</h2>
          <p>{t('accounts.emptyBody')}</p>
        </div>
      )}
    </section>
  );
}
