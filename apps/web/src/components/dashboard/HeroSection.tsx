import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { monthLabel } from '../../lib/format';

/** Hero totals are computed from the Sheet by the Apps Script aggregation. */
export function HeroSection({ data }: { data: DashboardPayload }) {
  const eurTotal = data.totalBalance.EUR ?? 0;
  const spending = data.monthlySpending.EUR ?? 0;
  const previous = data.previousMonthSpending.EUR ?? 0;
  const hasDelta = previous > 0 && spending > 0;
  const deltaPct = hasDelta ? ((spending - previous) / previous) * 100 : 0;

  const fund = data.carFund;
  const progress = fund.targetCents > 0 ? Math.min(100, (fund.currentCents / fund.targetCents) * 100) : 0;
  const monthsLeft =
    fund.minimumMonthlyCents > 0 && fund.targetCents > fund.currentCents ? Math.ceil((fund.targetCents - fund.currentCents) / fund.minimumMonthlyCents) : 0;
  const projected = monthsLeft
    ? new Date(new Date(`${data.asOf}T00:00:00`).getTime() + monthsLeft * 30.44 * 86400000).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
    : undefined;

  return (
    <>
      <section className="hero">
        <div>
          <span className="label">Total money · EUR</span>
          <div className="total">{formatCents(eurTotal, 'EUR')}</div>
          {hasDelta && (
            <div className="delta">
              {deltaPct >= 0 ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}{' '}
              {Math.abs(deltaPct).toFixed(1)}%{' '}
              <span>vs. {monthLabel(data.month)} spending</span>
            </div>
          )}
        </div>
        <div className="hero-side">
          <span>Car fund</span>
          <strong>
            {formatCents(fund.currentCents, 'EUR')} <small>/ {formatCents(fund.targetCents, 'EUR')}</small>
          </strong>
          <div className="progress">
            <i style={{ width: `${progress.toFixed(1)}%` }} />
          </div>
          <span className="muted">
            {progress.toFixed(1)}%{projected ? ` · projected ${projected}` : ''}
          </span>
        </div>
      </section>
    </>
  );
}
