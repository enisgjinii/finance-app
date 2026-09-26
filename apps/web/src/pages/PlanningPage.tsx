import { Car, CreditCard, Plus, SlidersHorizontal } from 'lucide-react';
import { calculateDebtTotal, calculateGoalProgress, formatCents, isOpenStatus, sumCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useBudget, useCarGoal, useDebts } from '../hooks/queries';
import { InfoCard } from '../components/common/InfoCard';
import { QueryError } from '../components/common/QueryState';
import { SkeletonRows } from '../components/common/Skeleton';
import { monthLabel } from '../lib/format';
import { useI18n } from '../i18n';

const OPEN = ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'];

export function PlanningPage({ notify, onAdd }: PageProps) {
  const { t, locale } = useI18n();
  const carGoal = useCarGoal();
  const debts = useDebts();
  const budget = useBudget();

  const progress = carGoal.data ? calculateGoalProgress(carGoal.data.currentCents, carGoal.data.targetCents) : undefined;
  const debtTotal = debts.data ? calculateDebtTotal(debts.data) : 0;
  const activeDebts = debts.data ? debts.data.filter((d) => isOpenStatus(d.status)) : [];
  const limitTotal = budget.data ? sumCents(budget.data.categories.map((c) => c.limitCents)) : 0;
  const spentTotal = budget.data ? sumCents(budget.data.categories.map((c) => c.spentCents)) : 0;

  if (carGoal.isPending || debts.isPending)
    return (
      <section className="page" aria-busy="true">
        <div className="page-title">
          <div>
            <span className="label">{t('planning.eyebrow')}</span>
            <h2>{t('planning.title')}</h2>
          </div>
        </div>
        <div className="business-grid">
          {[0, 1, 2].map((i) => (
            <div className="sk-metric" key={i} style={{ minHeight: 140 }} />
          ))}
        </div>
        <div className="sk-panel" style={{ marginTop: 12 }} />
      </section>
    );

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('planning.eyebrow')}</span>
          <h2>{t('planning.title')}</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          {t('planning.addBudget')}
        </button>
      </div>
      <div className="business-grid">
        {carGoal.isError ? (
          <QueryError error={carGoal.error} />
        ) : !carGoal.data || !progress ? (
          <InfoCard label={t('planning.carFund')} value="—" detail={t('planning.goalLoading')} icon={<Car />} />
        ) : (
          <InfoCard
            label={t('planning.carFund')}
            value={`${formatCents(carGoal.data.currentCents, 'EUR')} / ${formatCents(carGoal.data.targetCents, 'EUR')}`}
            detail={t('planning.goalDetail', {
              percent: progress.percent.toFixed(1),
              minimum: formatCents(carGoal.data.minimumMonthlyCents, 'EUR'),
            })}
            icon={<Car />}
          />
        )}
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
      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">{t('planning.health')}</span>
            <h2>{budget.data ? t('planning.categoriesTitle', { month: monthLabel(budget.data.month, locale) }) : t('planning.categoriesFallback')}</h2>
          </div>
        </div>
        {budget.isPending ? (
          <SkeletonRows count={3} h={52} />
        ) : budget.isError ? (
          <QueryError error={budget.error} />
        ) : budget.data.categories.length ? (
          budget.data.categories.map((c) => {
            const pct = c.limitCents > 0 ? Math.min(150, Math.round((c.spentCents / c.limitCents) * 100)) : 100;
            return (
              <div className="budget-row" key={c.name}>
                <div>
                  <strong>{c.name}</strong>
                  <small>{t('planning.spentOf', { spent: formatCents(c.spentCents, 'EUR'), limit: formatCents(c.limitCents, 'EUR') })}</small>
                </div>
                <div className="budget-bar">
                  <i style={{ width: `${pct}%` }} />
                </div>
                <span className="status">{c.spentCents > c.limitCents ? t('planning.exceeded') : t('planning.review')}</span>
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
      {debts.data && debts.data.length > 0 && (
        <div className="panel" style={{ marginTop: 12 }}>
          <div className="panel-head">
            <div>
              <span className="label">{t('planning.obligations')}</span>
              <h2>{t('planning.debtsTitle')}</h2>
            </div>
            <button className="quiet" onClick={() => notify(t('planning.manageToast'))}>
              {t('planning.manage')}
            </button>
          </div>
          {activeDebts.map((d) => (
            <div className="budget-row" key={d.id}>
              <div>
                <strong>{d.creditor}</strong>
                <small>
                  {t('planning.debtRow', {
                    remaining: formatCents(d.remainingAmountCents, 'EUR'),
                    original: formatCents(d.originalAmountCents, 'EUR'),
                    minimum: formatCents(d.minimumPaymentCents, 'EUR'),
                    due: d.dueDate ? t('planning.debtDue', { date: d.dueDate }) : '',
                  })}
                </small>
              </div>
              <div className="budget-bar">
                <i style={{ width: `${d.percentagePaid}%` }} />
              </div>
              <span className="status">{d.priority}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
