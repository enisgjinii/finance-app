import { Plus } from 'lucide-react';
import type { PageProps } from '../app/router';
import { useAccounts } from '../hooks/queries';
import { AccountCard } from '../components/accounts/AccountCard';
import { QueryError, QueryLoading } from '../components/common/QueryState';

export function AccountsPage({ onAdd }: PageProps) {
  const accounts = useAccounts();

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">Money locations</span>
          <h2>Accounts</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          Add account
        </button>
      </div>
      {accounts.isPending ? (
        <QueryLoading label="Reading Llogaritë v2…" />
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
          <h2>No accounts returned</h2>
          <p>“Llogaritë v2” has no populated rows yet.</p>
        </div>
      )}
    </section>
  );
}
