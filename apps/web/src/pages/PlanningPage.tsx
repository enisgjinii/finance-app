import { useEffect, useState } from 'react';
import { Car, CreditCard, Plus, SlidersHorizontal } from 'lucide-react';
import { calculateDebtTotal, calculateGoalProgress, formatCents, isOpenStatus, sumCents, toCents } from '@finance/engine';
import { useI18n } from '../i18n';
import { InfoCard } from '../components/common/InfoCard';
import { QueryError } from '../components/common/QueryState';
import { SkeletonRows } from '../components/common/Skeleton';
import { useAnalytics, useBudget, useCarGoal, useDebts } from '../hooks/queries';
import { newIdempotencyKey, useCloseDebt, useRecordDebtPayment, useUpdateBudget, useUpdateCarGoal } from '../hooks/mutations';
import { shortDate } from '../lib/format';

export function PlanningPage() {
  const { t, locale } = useI18n();
  const carGoal = useCarGoal();
  const debts = useDebts();
  const budget = useBudget();
  const analytics = useAnalytics('EUR');

  const updateBudget = useUpdateBudget();
  const updateCarGoal = useUpdateCarGoal();
  const recordPayment = useRecordDebtPayment();
  const closeDebt = useCloseDebt();

  const [limits, setLimits] = useState<Record<string, string>>({});
  const [editingLimits, setEditingLimits] = useState(false);
  const [reserve, setReserve] = useState('');
  const [target, setTarget] = useState('');
  const [minimumMonthly, setMinimumMonthly] = useState('');
  const [carEditing, setCarEditing] = useState(false);
  const [payingDebt, setPayingDebt] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCreatesTx, setPayCreatesTx] = useState(false);
  // One key per opened payment form: a double-click replays instead of writing
  // a second payment row.
  const [payKey, setPayKey] = useState(() => newIdempotencyKey('web-debt-payment'));
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!budget.data) return;
    setLimits(Object.fromEntries(budget.data.categories.map((category) => [category.name, String(category.limitCents / 100)])));
    setReserve(String(budget.data.protectedReserveCents / 100));
  }, [budget.data]);

  useEffect(() => {
    if (!carGoal.data) return;
    setTarget(String(carGoal.data.targetCents / 100));
    setMinimumMonthly(String(carGoal.data.minimumMonthlyCents / 100));
  }, [carGoal.data]);

  if (carGoal.isPending || debts.isPending || budget.isPending) {
    return (
      <section className="page" aria-busy="true">
        <div className="page-title">
          <div>
            <span className="label">{t('planning.eyebrow')}</span>
            <h2>{t('planning.title')}</h2>
          </div>
        </div>
        <div className="business-grid">
          {[0, 1, 2].map((index) => (
            <div className="sk-metric" key={index} style={{ minHeight: 140 }} />
          ))}
        </div>
        <div className="sk-panel" style={{ marginTop: 12 }} />
      </section>
    );
  }
  if (carGoal.isError) return <QueryError error={carGoal.error} />;
  if (debts.isError) return <QueryError error={debts.error} />;
  if (budget.isError) return <QueryError error={budget.error} />;

  const progress = carGoal.data ? calculateGoalProgress(carGoal.data.currentCents, carGoal.data.targetCents) : undefined;
  const debtTotal = debts.data ? calculateDebtTotal(debts.data) : 0;
  const activeDebts = debts.data ? debts.data.filter((debt) => isOpenStatus(debt.status)) : [];
  const limitTotal = budget.data ? sumCents(budget.data.categories.map((category) => category.limitCents)) : 0;
  const spentTotal = budget.data ? sumCents(budget.data.categories.map((category) => category.spentCents)) : 0;
  const carProjection = analytics.data?.carGoal;

  const saveLimits = async () => {
    if (!budget.data) return;
    const categoryLimits: Record<string, number> = {};
    for (const category of budget.data.categories) {
      const value = Number(limits[category.name]);
      if (Number.isFinite(value) && value >= 0) categoryLimits[category.name] = toCents(value);
    }
    const reserveValue = Number(reserve);
    try {
      await updateBudget.mutateAsync({
        categoryLimits,
        protectedReserveCents: Number.isFinite(reserveValue) && reserveValue >= 0 ? toCents(reserveValue) : undefined,
      });
      setEditingLimits(false);
    } catch (error) {
      setNotice((error as { code?: string }).code === 'sheet_mismatch' ? t('budget.unknownCategory') : null);
    }
  };

  const saveCarGoal = async () => {
    const targetValue = Number(target);
    const minimumValue = Number(minimumMonthly);
    try {
      await updateCarGoal.mutateAsync({
        targetCents: Number.isFinite(targetValue) && targetValue >= 0 ? toCents(targetValue) : undefined,
        minimumMonthlyCents: Number.isFinite(minimumValue) && minimumValue >= 0 ? toCents(minimumValue) : undefined,
      });
      setCarEditing(false);
    } catch {
      // Reported by the mutation hook.
    }
  };

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('planning.eyebrow')}</span>
          <h2>{t('planning.title')}</h2>
        </div>
        <button className="primary" onClick={() => setEditingLimits((open) => !open)}>
          <Plus size={17} />
          {t('budget.editLimits')}
        </button>
      </div>

      <div className="business-grid">
        <InfoCard
          label={t('planning.carFund')}
          value={`${formatCents(carGoal.data?.currentCents ?? 0, 'EUR')} / ${formatCents(carGoal.data?.targetCents ?? 0, 'EUR')}`}
          detail={
            progress
              ? carProjection?.estimatedMonth
                ? `${progress.percent.toFixed(1)}% · ${t('analytics.carGoalEta', { month: carProjection.estimatedMonth })}`
                : `${progress.percent.toFixed(1)}% · ${t('analytics.carGoalNoPace')}`
              : t('common.loading')
          }
          icon={<Car />}
        />
        <InfoCard
          label={t('planning.activeDebt')}
          value={formatCents(debtTotal, 'EUR')}
          detail={t('planning.debtDetail', { count: activeDebts.length })}
          icon={<CreditCard />}
        />
        <InfoCard
          label={t('planning.monthlyBudget')}
          value={t('planning.budgetLimits', { value: formatCents(limitTotal, 'EUR') })}
          detail={t('planning.budgetSpent', { value: formatCents(spentTotal, 'EUR') })}
          icon={<SlidersHorizontal />}
        />
      </div>

      {notice && (
        <p className="notice warn" role="alert">
          {notice}
        </p>
      )}

      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">{t('planning.health')}</span>
            <h2>{budget.data ? t('planning.categoriesTitle', { month: budget.data.month }) : t('planning.categoriesFallback')}</h2>
          </div>
          <button className="link" onClick={() => setEditingLimits((open) => !open)}>
            {t('budget.editLimits')}
          </button>
        </div>

        {editingLimits && budget.data && (
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              void saveLimits();
            }}
          >
            {budget.data.categories.map((category) => (
              <label key={category.name}>
                {t('budget.limitFor', { name: category.name })}
                <input
                  value={limits[category.name] ?? ''}
                  onChange={(event) => setLimits((current) => ({ ...current, [category.name]: event.target.value }))}
                  inputMode="decimal"
                />
                <small className="muted">
                  {t('budget.spent')} {formatCents(category.spentCents, 'EUR')} / {t('budget.limit')} {formatCents(category.limitCents, 'EUR')}
                </small>
              </label>
            ))}
            <label>
              {t('budget.protectedReserve')}
              <input value={reserve} onChange={(event) => setReserve(event.target.value)} inputMode="decimal" />
            </label>
            <p className="muted wide">{t('budget.formulaNote')}</p>
            <div className="row-actions wide">
              <button type="button" className="outline" onClick={() => setEditingLimits(false)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="primary" disabled={updateBudget.isPending}>
                {updateBudget.isPending ? t('editor.saving') : t('budget.saveLimits')}
              </button>
            </div>
          </form>
        )}

        {budget.data?.categories.length ? (
          budget.data.categories.map((category) => {
            const percent = category.limitCents > 0 ? Math.min(150, Math.round((category.spentCents / category.limitCents) * 100)) : 100;
            const remaining = category.limitCents - category.spentCents;
            return (
              <div className="budget-row" key={category.name}>
                <div>
                  <strong>{category.name}</strong>
                  <small>
                    {t('budget.spent')} {formatCents(category.spentCents, 'EUR')} / {t('budget.limit')} {formatCents(category.limitCents, 'EUR')} ·{' '}
                    {remaining >= 0 ? `${t('budget.remaining')} ${formatCents(remaining, 'EUR')}` : t('budget.overBy', { amount: formatCents(-remaining, 'EUR') })}
                  </small>
                </div>
                <div className="budget-bar">
                  <i style={{ width: `${percent}%` }} />
                </div>
                <span className="status">{t('budget.utilization', { percent: String(percent) })}</span>
              </div>
            );
          })
        ) : (
          <div className="empty-state">
            <h2>{t('planning.budgetEmptyTitle')}</h2>
            <p>{t('planning.budgetEmptyBody')}</p>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">{t('planning.obligations')}</span>
            <h2>{t('planning.debtsTitle')}</h2>
          </div>
          <button className="link" onClick={() => setCarEditing((open) => !open)}>
            {t('carGoal.edit')}
          </button>
        </div>

        {carEditing && (
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              void saveCarGoal();
            }}
          >
            <label>
              {t('carGoal.target')}
              <input value={target} onChange={(event) => setTarget(event.target.value)} inputMode="decimal" />
            </label>
            <label>
              {t('carGoal.minimumMonthly')}
              <input value={minimumMonthly} onChange={(event) => setMinimumMonthly(event.target.value)} inputMode="decimal" />
            </label>
            <div className="row-actions wide">
              <button type="button" className="outline" onClick={() => setCarEditing(false)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="primary" disabled={updateCarGoal.isPending}>
                {updateCarGoal.isPending ? t('editor.saving') : t('common.save')}
              </button>
            </div>
          </form>
        )}

        {activeDebts.length ? (
          activeDebts.map((debt) => (
            <div className="debt-card" key={debt.id}>
              <div className="budget-row">
                <div>
                  <strong>{debt.creditor}</strong>
                  <small>
                    {t('debt.remaining')} {formatCents(debt.remainingAmountCents, 'EUR')} · {t('planning.debtRow', {
                      remaining: formatCents(debt.remainingAmountCents, 'EUR'),
                      original: formatCents(debt.originalAmountCents, 'EUR'),
                      minimum: formatCents(debt.minimumPaymentCents, 'EUR'),
                      due: debt.dueDate ? shortDate(debt.dueDate, locale) : '',
                    })}
                  </small>
                </div>
                <div className="budget-bar">
                  <i style={{ width: `${debt.percentagePaid}%` }} />
                </div>
                <span className="status">{t('debt.paid', { percent: debt.percentagePaid.toFixed(0) })}</span>
              </div>
              {debt.legacy ? (
                <p className="muted">{t('detail.legacyNotice')}</p>
              ) : (
                <div className="row-actions">
                  <button
                    className="outline"
                    onClick={() => {
                      const opening = payingDebt !== debt.id;
                      setPayingDebt(opening ? debt.id : null);
                      if (opening) {
                        setPayAmount('');
                        setPayKey(newIdempotencyKey('web-debt-payment'));
                      }
                    }}
                  >
                    {t('debt.recordPayment')}
                  </button>
                  {debt.remainingAmountCents === 0 && (
                    <button
                      className="quiet"
                      disabled={closeDebt.isPending}
                      onClick={() => void closeDebt.mutateAsync({ id: debt.id, expectedSyncVersion: debt.syncVersion }).catch(() => undefined)}
                    >
                      {t('debt.close')}
                    </button>
                  )}
                </div>
              )}
              {payingDebt === debt.id && (
                <div className="confirm wide">
                  <label>
                    {t('debt.paymentAmount')}
                    <input
                      value={payAmount}
                      onChange={(event) => setPayAmount(event.target.value)}
                      inputMode="decimal"
                      placeholder="0.00"
                      max={debt.remainingAmountCents / 100}
                    />
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={payCreatesTx} onChange={(event) => setPayCreatesTx(event.target.checked)} />
                    <span>{t('debt.createTransaction')}</span>
                  </label>
                  <div className="row-actions">
                    <button className="outline" onClick={() => setPayingDebt(null)}>
                      {t('common.cancel')}
                    </button>
                    <button
                      className="primary"
                      disabled={recordPayment.isPending}
                      onClick={() => {
                        const value = Number(payAmount);
                        void recordPayment
                          .mutateAsync({
                            id: debt.id,
                            amountCents: toCents(value),
                            createTransaction: payCreatesTx,
                            expectedSyncVersion: debt.syncVersion,
                            idempotencyKey: payKey,
                          })
                          .then(() => {
                            setPayingDebt(null);
                            setPayAmount('');
                          })
                          .catch(() => undefined);
                      }}
                    >
                      {recordPayment.isPending ? t('editor.saving') : t('debt.recordPayment')}
                    </button>
                  </div>
                </div>
              )}
              {debt.payments && debt.payments.length > 0 && (
                <details>
                  <summary>{t('debt.payments')} ({debt.payments.length})</summary>
                  <ul>
                    {debt.payments.map((payment) => (
                      <li key={payment.id}>
                        {shortDate(payment.paidOn, locale)} · {formatCents(payment.amountCents, 'EUR')}
                        {payment.linkedTransactionId ? ` · ${t('invoices.linkedTransaction')} ${payment.linkedTransactionId}` : ''}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))
        ) : (
          <div className="empty-state">
            <h2>{t('debt.empty')}</h2>
          </div>
        )}
      </div>
    </section>
  );
}
