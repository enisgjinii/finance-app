import { ArrowDownLeft, ArrowUpRight, Landmark, Wallet } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useDashboard } from '../hooks/queries';
import { CashFlowPanel } from '../components/dashboard/CashFlowPanel';
import { HeroSection } from '../components/dashboard/HeroSection';
import { Metric } from '../components/dashboard/Metric';
import { PendingPanel } from '../components/dashboard/PendingPanel';
import { TransactionRow } from '../components/common/TransactionRow';
import { DashboardSkeleton } from '../components/common/Skeleton';
import { QueryError } from '../components/common/QueryState';
import { readSettings } from '../lib/settings';
import { monthLabel } from '../lib/format';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/en';

const SCOPES: { value: 'all' | 'personal' | 'business'; labelKey: MessageKey }[] = [
  { value: 'all', labelKey: 'scope.all' },
  { value: 'personal', labelKey: 'scope.personal' },
  { value: 'business', labelKey: 'scope.business' },
];

export function DashboardPage({ scope, setScope, onNavigate }: PageProps) {
  const { t, locale } = useI18n();
  const dashboard = useDashboard();
  const settings = readSettings();

  if (dashboard.isPending) return <DashboardSkeleton />;
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const recent = data.recentTransactions.filter((tx) => scope === 'all' || tx.scope === scope);
  const monthSpending = data.monthlySpending.EUR ?? 0;
  const taxReserveCents = Math.round(((data.analytics.businessIncomeMonthEurCents ?? 0) * settings.taxRatePercent) / 100);

  return (
    <>
      <HeroSection data={data} />
      <div className="scope-tabs">
        <span>{t('dashboard.view')}</span>
        {SCOPES.map((option) => (
          <button key={option.value} className={scope === option.value ? 'selected' : ''} onClick={() => setScope(option.value)}>
            {t(option.labelKey)}
          </button>
        ))}
      </div>
      <section className="metric-grid">
        <Metric label={t('metric.availableMoney')} value={formatCents(data.availableMoneyCents, 'EUR')} sub={t('metric.afterReserve')} icon={<Wallet />} />
        <Metric
          label={t('metric.avg6m')}
          value={formatCents(data.analytics.averageSixMonthIncomeCents, 'EUR')}
          sub={t('metric.ledgerAverage')}
          icon={<ArrowDownLeft />}
          positive
        />
        <Metric label={t('metric.thisMonth')} value={formatCents(monthSpending, 'EUR')} sub={t('metric.transfersExcluded')} icon={<ArrowUpRight />} />
        <Metric
          label={t('metric.taxReserve')}
          value={formatCents(taxReserveCents, 'EUR')}
          sub={t('metric.taxEstimate', { rate: settings.taxRatePercent, month: monthLabel(data.month, locale) })}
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
            <span className="label">{t('latest.label')}</span>
            <h2>{t('latest.recent')}</h2>
          </div>
          <button className="link" onClick={() => onNavigate('Transactions')}>
            {t('latest.all')}
          </button>
        </div>
        <div className="tx-list">
          {recent.length ? (
            recent.map((tx) => <TransactionRow t={tx} key={tx.id} />)
          ) : (
            <div className="empty-state">
              <h2>{t('latest.emptyTitle')}</h2>
              <p>{t('latest.emptyBody')}</p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
