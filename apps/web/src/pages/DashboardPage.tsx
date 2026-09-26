import type { ReactNode } from 'react';
import { formatCents } from '@finance/engine';
import { ArrowDownLeft, ArrowUpRight, CalendarClock, Landmark, PiggyBank, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { useI18n } from '../i18n';
import { monthLabel, shortDate } from '../lib/format';
import { useAnalytics, useDashboard, useForecast, useOverview } from '../hooks/queries';
import { InfoCard } from '../components/common/InfoCard';
import { DashboardSkeleton, SkeletonPanel } from '../components/common/Skeleton';
import { QueryError } from '../components/common/QueryState';
import { TransactionRow } from '../components/common/TransactionRow';
import { HeroSection } from '../components/dashboard/HeroSection';
import { CashFlowPanel } from '../components/dashboard/CashFlowPanel';
import { PendingPanel } from '../components/dashboard/PendingPanel';
import { Metric } from '../components/dashboard/Metric';
import { readSettings } from '../lib/settings';
import type { ScopeFilter } from '../app/router';
import type { MessageKey } from '../i18n/en';

const SCOPES: { value: ScopeFilter; labelKey: MessageKey }[] = [
  { value: 'all', labelKey: 'scope.all' },
  { value: 'personal', labelKey: 'scope.personal' },
  { value: 'business', labelKey: 'scope.business' },
];

export function DashboardPage({
  scope,
  setScope,
  onNavigate,
  onOpenTransaction,
}: {
  scope: ScopeFilter;
  setScope: (scope: ScopeFilter) => void;
  onNavigate: (page: 'Transactions' | 'Business' | 'Planning' | 'Invoices' | 'Accounts' | 'Settings' | 'Overview') => void;
  onOpenTransaction: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const dashboard = useDashboard();
  const overview = useOverview();
  const analytics = useAnalytics('EUR');
  const forecast = useForecast('EUR');
  const settings = readSettings();

  if (dashboard.isPending) return <DashboardSkeleton />;
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const recent = data.recentTransactions.filter((tx) => scope === 'all' || tx.scope === scope);
  const taxReserveCents = Math.round(((data.analytics.businessIncomeMonthEurCents ?? 0) * settings.taxRatePercent) / 100);
  const writeBlock = overview.data?.writeCapability.enabled === false ? overview.data.writeCapability.reason : undefined;

  return (
    <>
      <HeroSection data={data} />

      {writeBlock && (
        <div className="banner" role="status">
          <strong>{t('killSwitch.title')}</strong>
          <p>{t('killSwitch.body')}</p>
          {writeBlock && <p className="muted">{writeBlock}</p>}
        </div>
      )}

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
        <Metric
          label={t('metric.thisMonth')}
          value={formatCents(data.monthlySpending.EUR ?? 0, 'EUR')}
          sub={t('metric.transfersExcluded')}
          icon={<ArrowUpRight />}
        />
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

      <AnalyticsSection />

      <ForecastSection />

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
            recent.map((tx) => (
              <button type="button" className="tx-row-button" key={tx.id} onClick={() => onOpenTransaction(tx.id)}>
                <TransactionRow t={tx} />
              </button>
            ))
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

/* ─────────────────────────── analytics ─────────────────────────── */

function AnalyticsSection() {
  const { t, locale } = useI18n();
  const analytics = useAnalytics('EUR');
  if (analytics.isPending) return <SkeletonPanel />;
  if (analytics.isError || !analytics.data) return null;
  const data = analytics.data;

  const rows: { label: string; value: string; detail: string; icon: ReactNode }[] = [
    {
      label: t('analytics.ytd'),
      value: formatCents(data.ytd.incomeCents, data.currency),
      detail: `${t('analytics.savingsRate')} ${data.ytd.savingsRatePercent.toFixed(1)}%`,
      icon: <TrendingUp />,
    },
    {
      label: t('analytics.runway'),
      value: data.cashRunwayMonths === null ? '—' : String(data.cashRunwayMonths),
      detail: data.cashRunwayMonths === null ? t('analytics.runwayNone') : t('analytics.runwayMonths', { months: String(data.cashRunwayMonths) }),
      icon: <PiggyBank />,
    },
    {
      label: t('analytics.projectedEom'),
      value: formatCents(data.projectedEndOfMonthCents, data.currency),
      detail: shortDate(data.asOf, locale),
      icon: <CalendarClock />,
    },
    {
      label: t('analytics.receivables'),
      value: formatCents(data.receivables.outstandingCents, data.currency),
      detail: `${t('analytics.overdue')} ${formatCents(data.receivables.overdueCents, data.currency)}`,
      icon: <TrendingDown />,
    },
  ];

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <span className="label">{t('analytics.title')}</span>
          <h2>{t('analytics.title')}</h2>
        </div>
      </div>
      <div className="business-grid">
        {rows.map((row) => (
          <InfoCard key={row.label} label={row.label} value={row.value} detail={row.detail} icon={row.icon} />
        ))}
      </div>

      <div className="split-grid">
        <Breakdown title={t('analytics.incomeByClient')} rows={data.incomeByClient} currency={data.currency} />
        <Breakdown title={t('analytics.expenseByCategory')} rows={data.expenseByCategory} currency={data.currency} />
      </div>

      <div className="aging-row">
        {(
          [
            ['analytics.agingCurrent', data.receivablesAging.current],
            ['analytics.aging1to30', data.receivablesAging.d1to30],
            ['analytics.aging31to60', data.receivablesAging.d31to60],
            ['analytics.aging60plus', data.receivablesAging.d60plus],
          ] as [MessageKey, number][]
        ).map(([key, value]) => (
          <div key={key}>
            <span className="label">{t(key)}</span>
            <strong>{formatCents(value, data.currency)}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

function Breakdown({ title, rows, currency }: { title: string; rows: { label: string; amountCents: number; sharePercent: number }[]; currency: 'EUR' | 'USD' }) {
  const { t } = useI18n();
  if (!rows.length) return null;
  return (
    <div className="breakdown">
      <span className="label">{title}</span>
      {rows.slice(0, 6).map((row) => (
        <div key={row.label} className="breakdown-row">
          <span>{row.label}</span>
          <div className="budget-bar">
            <i style={{ width: `${Math.min(100, row.sharePercent)}%` }} />
          </div>
          <strong>{formatCents(row.amountCents, currency)}</strong>
          <small className="muted">{t('analytics.share', { percent: String(row.sharePercent) })}</small>
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────────── forecast ─────────────────────────── */

function ForecastSection() {
  const { t, locale } = useI18n();
  const forecast = useForecast('EUR');
  if (forecast.isPending) return <SkeletonPanel />;
  if (forecast.isError || !forecast.data) return null;
  const data = forecast.data;

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <span className="label">{t('forecast.title')}</span>
          <h2>{t('forecast.title')}</h2>
        </div>
      </div>
      <p className="muted">{t('forecast.subtitle')}</p>
      <div className="forecast-grid">
        {data.horizons.map((horizon) => (
          <div key={horizon.days} className="forecast-card">
            <span className="label">{t('forecast.days', { days: String(horizon.days) })}</span>
            <strong>{formatCents(horizon.projectedBalanceCents, data.currency)}</strong>
            <small className="muted">{shortDate(horizon.endDate, locale)}</small>
            <div className="forecast-lines">
              <span className="known">
                {t('forecast.knownIn')} {formatCents(horizon.knownInflowCents, data.currency)} · {t('forecast.knownOut')}{' '}
                {formatCents(horizon.knownOutflowCents, data.currency)}
              </span>
              <span className="estimated">
                {t('forecast.estimatedIn')} {formatCents(horizon.estimatedInflowCents, data.currency)} ·{' '}
                {t('forecast.estimatedOut')} {formatCents(horizon.estimatedOutflowCents, data.currency)}
              </span>
              <small className="muted">{t('forecast.confidence', { percent: String(horizon.confidence) })}</small>
            </div>
            {horizon.items.length > 0 && (
              <ul className="forecast-items">
                {horizon.items.slice(0, 6).map((item, index) => (
                  <li key={`${item.date}-${index}`} className={item.kind}>
                    <span className="badge">{item.kind === 'known' ? t('forecast.known') : t('forecast.estimated')}</span>
                    <span>{shortDate(item.date, locale)}</span>
                    <span>{item.label}</span>
                    <strong>
                      {item.category === 'inflow' ? '+' : '−'}
                      {formatCents(item.amountCents, item.currency)}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
            {horizon.items.length === 0 && <p className="muted">{t('forecast.empty')}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}
