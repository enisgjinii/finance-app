import { useState } from 'react';
import { Ban, BriefcaseBusiness, CheckCircle2, Clock3, Landmark, Plus } from 'lucide-react';
import { formatCents, isOpenStatus, sumCents, toCents } from '@finance/engine';
import { useI18n } from '../i18n';
import { InfoCard } from '../components/common/InfoCard';
import { QueryError } from '../components/common/QueryState';
import { Select } from '../components/common/Select';
import { SkeletonRows } from '../components/common/Skeleton';
import { useAccounts, useDashboard, usePending } from '../hooks/queries';
import { newIdempotencyKey, useCancelPendingPayment, useCreatePendingPayment, useMarkPendingPaid } from '../hooks/mutations';
import { readSettings } from '../lib/settings';
import { shortDate } from '../lib/format';
import { ClientsPanel } from '../components/clients/ClientsPanel';

export function BusinessPage({ query }: { query: string }) {
  const { t, locale } = useI18n();
  const dashboard = useDashboard();
  const pending = usePending();
  const settings = readSettings();
  const [adding, setAdding] = useState(false);
  const [settling, setSettling] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const createPending = useCreatePendingPayment();
  const markPaid = useMarkPendingPaid();
  const cancelPending = useCancelPendingPayment();

  // Form state for a new receivable.
  const [client, setClient] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'EUR' | 'USD'>('EUR');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  // One key per form instance; the form remounts when closed, so each
  // open is a new intent and gets a new key.
  const [key] = useState(() => newIdempotencyKey('web-pending'));

  if (dashboard.isPending) {
    return (
      <section className="page" aria-busy="true">
        <div className="page-title">
          <div>
            <span className="label">{t('business.eyebrow')}</span>
            <h2>{t('business.title')}</h2>
          </div>
        </div>
        <div className="business-grid">
          {[0, 1, 2].map((index) => (
            <div className="sk-metric" key={index} style={{ minHeight: 140 }} />
          ))}
        </div>
        <div className="sk-panel" />
      </section>
    );
  }
  if (dashboard.isError) return <QueryError error={dashboard.error} />;

  const data = dashboard.data;
  const monthsElapsed = Number(data.month.slice(5)) || 1;
  const obligationsCents =
    Math.round((data.analytics.freelanceContractingYtdCents * (settings.taxRatePercent + settings.pensionRatePercent)) / 100) +
    settings.accountantMonthlyCents * monthsElapsed;

  const all = pending.data ?? [];
  const openPending = all.filter((row) => isOpenStatus(row.status));
  const eurTotal = sumCents(openPending.filter((row) => row.currency === 'EUR').map((row) => row.amountCents));
  const usdTotal = sumCents(openPending.filter((row) => row.currency === 'USD').map((row) => row.amountCents));

  const search = query.toLowerCase();
  const visible = all.filter((row) => !search || `${row.client} ${row.note ?? ''}`.toLowerCase().includes(search));

  const submitPending = async (event: React.FormEvent) => {
    event.preventDefault();
    const numeric = Number(amount);
    if (!client.trim()) return setFormError(t('pending.clientRequired'));
    if (!Number.isFinite(numeric) || numeric <= 0) return setFormError(t('editor.errorAmount'));
    setFormError(null);
    try {
      await createPending.mutateAsync({
        client: client.trim(),
        amountCents: toCents(numeric),
        currency,
        addedAt: new Date().toISOString().slice(0, 10),
        dueDate: dueDate || undefined,
        note: note.trim() || undefined,
        idempotencyKey: key,
      });
      setClient('');
      setAmount('');
      setDueDate('');
      setNote('');
      setAdding(false);
    } catch {
      // The mutation already surfaced the typed error.
    }
  };

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('business.eyebrow')}</span>
          <h2>{t('business.title')}</h2>
        </div>
        <button className="primary" onClick={() => setAdding((open) => !open)}>
          <Plus size={17} />
          {t('pending.create')}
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
        <InfoCard label={t('business.obligations')} value={formatCents(obligationsCents, 'EUR')} detail={t('business.obligationsDetail')} icon={<Landmark />} />
      </div>

      {adding && (
        <form className="panel" onSubmit={submitPending}>
          <div className="panel-head">
            <div>
              <span className="label">{t('pending.create')}</span>
              <h2>{t('pending.amount')}</h2>
            </div>
          </div>
          <div className="form-grid">
            <label>
              {t('pending.client')}
              <input value={client} onChange={(event) => setClient(event.target.value)} maxLength={120} required />
            </label>
            <label>
              {t('pending.amount')}
              <input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0.00" required />
            </label>
            <label>
              {t('editor.currency')}
              <Select
                block
                value={currency}
                ariaLabel={t('editor.currency')}
                onChange={(next) => setCurrency(next === 'USD' ? 'USD' : 'EUR')}
                options={[
                  { value: 'EUR', label: 'EUR' },
                  { value: 'USD', label: 'USD' },
                ]}
              />
            </label>
            <label>
              {t('pending.dueDate')}
              <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </label>
            <label className="wide">
              {t('editor.note')}
              <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
            </label>
          </div>
          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}
          <div className="row-actions">
            <button type="button" className="outline" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="primary" disabled={createPending.isPending}>
              {createPending.isPending ? t('editor.saving') : t('common.save')}
            </button>
          </div>
        </form>
      )}

      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">{t('business.clientMoney')}</span>
            <h2>{t('pending.title')}</h2>
          </div>
        </div>
        {pending.isPending ? (
          <SkeletonRows count={3} h={45} />
        ) : pending.isError ? (
          <QueryError error={pending.error} />
        ) : visible.length ? (
          <div className="pending-list">
            {visible.map((row) => (
              <div className="pending-row" key={row.id}>
                <div className="tx-icon neutral-bg">
                  <Clock3 size={16} />
                </div>
                <div className="tx-name">
                  <strong>{row.client}</strong>
                  <small>
                    {shortDate(row.addedAt, locale)} · {t(isOpenStatus(row.status) ? 'pending.openOnly' : 'pending.received')}
                    {row.dueDate ? ` · ${t('pending.dueDate')} ${shortDate(row.dueDate, locale)}` : ''}
                    {row.note ? ` · ${row.note}` : ''}
                    {row.legacy ? ` · ${t('detail.legacyNotice').slice(0, 0)}legacy` : ''}
                  </small>
                </div>
                <strong>{formatCents(row.amountCents, row.currency)}</strong>
                {row.legacy ? (
                  <span className="muted">{t('common.none')}</span>
                ) : isOpenStatus(row.status) ? (
                  <div className="row-actions">
                    <button className="outline" onClick={() => setSettling(settling === row.id ? null : row.id)}>
                      <CheckCircle2 size={14} /> {t('pending.markPaid')}
                    </button>
                    <button className="quiet" onClick={() => setCancelling(cancelling === row.id ? null : row.id)}>
                      <Ban size={14} /> {t('pending.cancel')}
                    </button>
                  </div>
                ) : (
                  <span className="status">{row.status}</span>
                )}
                {settling === row.id && (
                  <div className="confirm wide">
                    <p>{t('pending.createTransactionHint')}</p>
                    <label className="check">
                      <input type="checkbox" defaultChecked />
                      <span>{t('pending.createTransaction')}</span>
                    </label>
                    <div className="row-actions">
                      <button className="outline" onClick={() => setSettling(null)}>
                        {t('common.cancel')}
                      </button>
                      <button
                        className="primary"
                        disabled={markPaid.isPending}
                        onClick={(event) => {
                          const form = event.currentTarget.closest('.confirm') as HTMLElement;
                          const checked = form.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ?? true;
                          void markPaid
                            .mutateAsync({
                              id: row.id,
                              createTransaction: checked,
                              expectedSyncVersion: row.syncVersion,
                              idempotencyKey: `${key}-settle-${row.id}`,
                            })
                            .then(() => setSettling(null))
                            .catch(() => undefined);
                        }}
                      >
                        {markPaid.isPending ? t('editor.saving') : t('pending.markPaid')}
                      </button>
                    </div>
                  </div>
                )}
                {cancelling === row.id && (
                  <div className="confirm wide">
                    <p>{t('pending.cancelConfirm')}</p>
                    <div className="row-actions">
                      <button className="outline" onClick={() => setCancelling(null)}>
                        {t('common.cancel')}
                      </button>
                      <button
                        className="danger"
                        disabled={cancelPending.isPending}
                        onClick={() => {
                          void cancelPending
                            .mutateAsync({ id: row.id, expectedSyncVersion: row.syncVersion })
                            .then(() => setCancelling(null))
                            .catch(() => undefined);
                        }}
                      >
                        {t('pending.cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <h2>{t('pending.empty')}</h2>
            <p>{t('pending.emptyBody')}</p>
          </div>
        )}
      </div>

      <ClientsPanel />
    </section>
  );
}
