import { formatCents } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { monthLabel } from '../../lib/format';
import { useI18n } from '../../i18n';

/** Month-to-date cash flow rendered only from real ledger aggregates. */
export function CashFlowPanel({ data }: { data: DashboardPayload }) {
  const { t, locale } = useI18n();
  const income = data.monthlyIncome.EUR ?? 0;
  const spending = data.monthlySpending.EUR ?? 0;
  const net = data.netCashflow.EUR ?? 0;
  const max = Math.max(income, spending, 1);

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <span className="label">{t('cashflow.label')}</span>
          <h2>{monthLabel(data.month, locale)}</h2>
        </div>
      </div>
      <div className="cashflow-bars" aria-label={`${t('cashflow.income')} ${formatCents(income, 'EUR')}; ${t('cashflow.spending')} ${formatCents(spending, 'EUR')}`}>
        <div className="cashflow-bar-row">
          <div className="cashflow-bar-label">
            <span>{t('cashflow.income')}</span>
            <strong>{formatCents(income, 'EUR')}</strong>
          </div>
          <div className="cashflow-track"><i className="income" style={{ width: `${(income / max) * 100}%` }} /></div>
        </div>
        <div className="cashflow-bar-row">
          <div className="cashflow-bar-label">
            <span>{t('cashflow.spending')}</span>
            <strong>{formatCents(spending, 'EUR')}</strong>
          </div>
          <div className="cashflow-track"><i className="expense" style={{ width: `${(spending / max) * 100}%` }} /></div>
        </div>
      </div>
      <div className="legend cashflow-summary">
        <strong>{t('cashflow.net', { sign: net >= 0 ? '+' : '−', value: formatCents(Math.abs(net), 'EUR') })}</strong>
      </div>
    </div>
  );
}
