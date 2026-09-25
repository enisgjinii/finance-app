import { ArrowDownLeft, ArrowUpRight, Landmark, Wallet } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useDashboard } from '../hooks/queries';
import { CashFlowPanel } from '../components/dashboard/CashFlowPanel';
import { HeroSection } from '../components/dashboard/HeroSection';
import { Metric } from '../components/dashboard/Metric';
import { PendingPanel } from '../components/dashboard/PendingPanel';
import { TransactionRow } from '../components/common/TransactionRow';
import { QueryError, QueryLoading } from '../components/common/QueryState';
import { readSettings } from '../lib/settings';
import { monthLabel } from '../lib/format';

const SCOPES = ['all', 'personal', 'business'] as const;

export function DashboardPage({ scope, setScope, onNavigate }: PageProps) {
  const dashboard = useDashboard();
  const settings = readSettings();

  if (dashboard.isPending) return <QueryLoading label="Reading your Google Sheet…" />;
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const recent = data.recentTransactions.filter((t) => scope === 'all' || t.scope === scope);
  const monthSpending = data.monthlySpending.EUR ?? 0;
  const taxReserveCents = Math.round((monthSpending * settings.taxRatePercent) / 100);

  return (
    <>
      <HeroSection data={data} />
      <div className="scope-tabs">
        <span>View</span>
        {SCOPES.map((s) => (
          <button key={s} className={scope === s ? 'selected' : ''} onClick={() => setScope(s)}>
            {s[0].toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      <section className="metric-grid">
        <Metric label="Available money" value={formatCents(data.availableMoneyCents, 'EUR')} sub="After protected reserve" icon={<Wallet />} />
        <Metric
          label="6m income average"
          value={formatCents(data.analytics.averageSixMonthIncomeCents, 'EUR')}
          sub="Verified ledger average"
          icon={<ArrowDownLeft />}
          positive
        />
        <Metric label="This month spending" value={formatCents(monthSpending, 'EUR')} sub="Transfers excluded" icon={<ArrowUpRight />} />
        <Metric
          label="Tax reserve"
          value={formatCents(taxReserveCents, 'EUR')}
          sub={`Estimate · ${settings.taxRatePercent}% of ${monthLabel(data.month)} spending`}
          icon={<Landmark />}
          accent
        />
      </section>
      <section className="content-grid">
        <CashFlowPanel data={data} />
        <PendingPanel data={data} onNavigate={onNavigate} />
      </section>
      <section className="panel transactions">
        <div className="panel-head">
          <div>
            <span className="label">Latest activity</span>
            <h2>Recent transactions</h2>
          </div>
          <button className="link" onClick={() => onNavigate('Transactions')}>
            All transactions
          </button>
        </div>
        <div className="tx-list">
          {recent.length ? (
            recent.map((t) => <TransactionRow t={t} key={t.id} />)
          ) : (
            <div className="empty-state">
              <h2>No recent activity in this scope</h2>
              <p>Switch the view to “All” or add rows to Transaksionet.</p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
