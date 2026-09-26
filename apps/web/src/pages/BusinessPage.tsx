import { BriefcaseBusiness, Clock3, Landmark, Plus } from 'lucide-react';
import { formatCents, isOpenStatus, sumCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useDashboard, usePending } from '../hooks/queries';
import { InfoCard } from '../components/common/InfoCard';
import { TransactionRow } from '../components/common/TransactionRow';
import { QueryError } from '../components/common/QueryState';
import { SkeletonRows } from '../components/common/Skeleton';
import { readSettings } from '../lib/settings';
import { useI18n } from '../i18n';

const OPEN = ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'];

/**
 * Business overview. All money values derive from the Sheet; the "estimated
 * obligations" card is the only estimate and is built from Settings × data.
 */
export function BusinessPage({ query, onAdd }: PageProps) {
  const { t } = useI18n();
  const dashboard = useDashboard();
  const pending = usePending();
  const settings = readSettings();

  if (dashboard.isPending)
    return (
      <section className="page" aria-busy="true">
        <div className="page-title">
          <div>
            <span className="label">{t('business.eyebrow')}</span>
            <h2>{t('business.title')}</h2>
          </div>
        </div>
        <div className="business-grid">
          {[0, 1, 2].map((i) => (
            <div className="sk-metric" key={i} style={{ minHeight: 140 }} />
          ))}
        </div>
        <div className="sk-panel" />
      </section>
    );
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const monthsElapsed = Number(data.month.slice(5)) || 1;
  const obligationsCents =
    Math.round(data.analytics.freelanceContractingYtdCents * ((settings.taxRatePercent + settings.pensionRatePercent) / 100)) +
    settings.accountantMonthlyCents * monthsElapsed;

  const openPending = (pending.data ?? []).filter((p) => isOpenStatus(p.status));
  const eurTotal = sumCents(openPending.filter((p) => p.currency === 'EUR').map((p) => p.amountCents));
  const usdTotal = sumCents(openPending.filter((p) => p.currency === 'USD').map((p) => p.amountCents));

  const search = query.toLowerCase();
  const visiblePending = openPending.filter((p) => !search || `${p.client} ${p.note ?? ''}`.toLowerCase().includes(search));

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('business.eyebrow')}</span>
          <h2>{t('business.title')}</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          {t('business.addPayment')}
        </button>
      </div>
      <div className="business-grid">
        <InfoCard
          label={t('business.revenue')}
          value={formatCents(data.analytics.freelanceContractingYtdCents, 'EUR')}
          detail={t('business.revenueDetail', { year: data.month.slice(0, 4) })}
          icon={<BriefcaseBusiness />}
        />
        <InfoCard
          label={t('business.pendingMoney')}
          value={`${formatCents(eurTotal, 'EUR')} + ${formatCents(usdTotal, 'USD')}`}
          detail={t('business.pendingDetail', { count: openPending.length })}
          icon={<Clock3 />}
        />
        <InfoCard
          label={t('business.obligations')}
          value={formatCents(obligationsCents, 'EUR')}
          detail={t('business.obligationsDetail')}
          icon={<Landmark />}
        />
      </div>
      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">{t('business.clientMoney')}</span>
            <h2>{t('pending.title')}</h2>
          </div>
        </div>
        <div className="tx-list">
          {pending.isPending ? (
            <SkeletonRows count={3} h={45} />
          ) : pending.isError ? (
            <QueryError error={pending.error} />
          ) : visiblePending.length ? (
            visiblePending.map((p) => (
              <TransactionRow
                t={{
                  id: p.id,
                  date: p.addedAt,
                  account: p.client,
                  description: `${p.client} · ${p.note ?? t('business.awaitingPayment')}`,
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
              <h2>{t('business.emptyTitle')}</h2>
              <p>{t('business.emptyBody')}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
