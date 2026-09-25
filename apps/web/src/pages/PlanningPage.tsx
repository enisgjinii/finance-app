import { Car, CreditCard, SlidersHorizontal } from 'lucide-react';
import { calculateDebtTotal, calculateGoalProgress, formatCents, sumCents } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useBudget, useCarGoal, useDebts } from '../hooks/queries';
import { InfoCard } from '../components/common/InfoCard';
import { QueryError, QueryLoading } from '../components/common/QueryState';

export function PlanningPage({ notify }: PageProps) {
  const carGoal = useCarGoal();
  const debts = useDebts();
  const budget = useBudget();

  const progress = carGoal.data ? calculateGoalProgress(carGoal.data.currentCents, carGoal.data.targetCents) : undefined;
  const debtTotal = debts.data ? calculateDebtTotal(debts.data) : 0;
  const activeDebts = debts.data ? debts.data.filter((d) => ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'].includes(d.status.toLowerCase())) : [];
  const limitTotal = budget.data ? sumCents(budget.data.categories.map((c) => c.limitCents)) : 0;
  const spentTotal = budget.data ? sumCents(budget.data.categories.map((c) => c.spentCents)) : 0;

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">Plan with intent</span>
          <h2>Planning</h2>
        </div>
      </div>
      <div className="business-grid">
        {carGoal.isError ? (
          <QueryError error={carGoal.error} />
        ) : !carGoal.data || !progress ? (
          <InfoCard label="Car fund" value="—" detail="Loading goal from the Sheet" icon={<Car />} />
        ) : (
          <InfoCard
            label="Car fund"
            value={`${formatCents(carGoal.data.currentCents, 'EUR')} / ${formatCents(carGoal.data.targetCents, 'EUR')}`}
            detail={`${progress.percent.toFixed(1)}% complete · ${formatCents(carGoal.data.minimumMonthlyCents, 'EUR')} minimum/month`}
            icon={<Car />}
          />
        )}
        <InfoCard
          label="Active debt"
          value={formatCents(debtTotal, 'EUR')}
          detail={`${activeDebts.length} active obligations`}
          icon={<CreditCard />}
        />
        <InfoCard
          label="Monthly budget"
          value={`${formatCents(limitTotal, 'EUR')} total limits`}
          detail={`Current month: ${formatCents(spentTotal, 'EUR')}`}
          icon={<SlidersHorizontal />}
        />
      </div>
      <div className="panel">
        <div className="panel-head">
          <div>
            <span className="label">Budget health</span>
            <h2>{budget.data ? `${budget.data.month} categories` : 'Categories'}</h2>
          </div>
        </div>
        {budget.isPending ? (
          <QueryLoading label="Reading Buxheti…" />
        ) : budget.isError ? (
          <QueryError error={budget.error} />
        ) : budget.data.categories.length ? (
          budget.data.categories.map((c) => {
            const pct = c.limitCents > 0 ? Math.min(150, Math.round((c.spentCents / c.limitCents) * 100)) : 100;
            return (
              <div className="budget-row" key={c.name}>
                <div>
                  <strong>{c.name}</strong>
                  <small>
                    {formatCents(c.spentCents, 'EUR')} spent of {formatCents(c.limitCents, 'EUR')}
                  </small>
                </div>
                <div className="budget-bar">
                  <i style={{ width: `${pct}%` }} />
                </div>
                <span className="status">{c.spentCents > c.limitCents ? 'Exceeded' : 'Review'}</span>
              </div>
            );
          })
        ) : (
          <div className="empty-state">
            <h2>No budget categories detected</h2>
            <p>Check the label keywords in google-apps-script/Config.gs against your Buxheti sheet.</p>
          </div>
        )}
      </div>
      {debts.data && debts.data.length > 0 && (
        <div className="panel" style={{ marginTop: 12 }}>
          <div className="panel-head">
            <div>
              <span className="label">Obligations</span>
              <h2>Debts · Borxhet</h2>
            </div>
            <button className="quiet" onClick={() => notify('Debt edits arrive with the write phase')}>
              Manage
            </button>
          </div>
          {activeDebts.map((d) => (
            <div className="budget-row" key={d.id}>
              <div>
                <strong>{d.creditor}</strong>
                <small>
                  {formatCents(d.remainingAmountCents, 'EUR')} left of {formatCents(d.originalAmountCents, 'EUR')} · min{' '}
                  {formatCents(d.minimumPaymentCents, 'EUR')}/mo{d.dueDate ? ` · due ${d.dueDate}` : ''}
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
