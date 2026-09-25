import { BriefcaseBusiness, Clock3, Landmark } from 'lucide-react';
import { formatCents, sumCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useDashboard, usePending } from '../hooks/queries';
import { InfoCard } from '../components/common/InfoCard';
import { TransactionRow } from '../components/common/TransactionRow';
import { QueryError, QueryLoading } from '../components/common/QueryState';
import { readSettings } from '../lib/settings';

/**
 * Business overview. All money values derive from the Sheet; the "estimated
 * obligations" card is the only estimate and is built from Settings × data.
 */
export function BusinessPage({ query }: PageProps) {
  const dashboard = useDashboard();
  const pending = usePending();
  const settings = readSettings();

  if (dashboard.isPending) return <QueryLoading label="Loading business overview…" />;
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const monthsElapsed = Number(data.month.slice(5)) || 1;
  const obligationsCents =
    Math.round(((data.analytics.freelanceContractingYtdCents * (settings.taxRatePercent + settings.pensionRatePercent)) / 100)) +
    settings.accountantMonthlyCents * monthsElapsed;

  const openPending = (pending.data ?? []).filter((p) => ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'].includes(p.status.toLowerCase()));
  const eurTotal = sumCents(openPending.filter((p) => p.currency === 'EUR').map((p) => p.amountCents));
  const usdTotal = sumCents(openPending.filter((p) => p.currency === 'USD').map((p) => p.amountCents));

  const search = query.toLowerCase();
  const visiblePending = openPending.filter((p) => !search || `${p.client} ${p.note ?? ''}`.toLowerCase().includes(search));

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">Enis Gjini B.I.</span>
          <h2>Business overview</h2>
        </div>
      </div>
      <div className="business-grid">
        <InfoCard
          label="Revenue this year"
          value={formatCents(data.analytics.freelanceContractingYtdCents, 'EUR')}
          detail="Freelance + contracting · 2026 YTD"
          icon={<BriefcaseBusiness />}
        />
        <InfoCard
          label="Pending client money"
          value={`${formatCents(eurTotal, 'EUR')} + ${formatCents(usdTotal, 'USD')}`}
          detail={`${openPending.length} open payments`}
          icon={<Clock3 />}
        />
        <InfoCard
          label="Estimated obligations"
          value={formatCents(obligationsCents, 'EUR')}
          detail="Tax + pension + accountant (from Settings)"
          icon={<Landmark />}
        />
      </div>
      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">Client money</span>
            <h2>Pending payments</h2>
          </div>
        </div>
        <div className="tx-list">
          {pending.isPending ? (
            <QueryLoading label="Loading Në pritje…" />
          ) : pending.isError ? (
            <QueryError error={pending.error} />
          ) : visiblePending.length ? (
            visiblePending.map((p) => (
              <TransactionRow
                t={{
                  id: p.id,
                  date: p.addedAt,
                  account: p.client,
                  description: `${p.client} · ${p.note ?? 'awaiting payment'}`,
                  amount: p.amountCents / 100,
                  currency: p.currency,
                  type: 'pending',
                  category: 'Freelance / Client',
                  scope: 'business',
                  verified: false,
                }}
                key={p.id}
              />
            ))
          ) : (
            <div className="empty-state">
              <h2>Nothing pending</h2>
              <p>No open rows in “Në pritje” match the current search.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
