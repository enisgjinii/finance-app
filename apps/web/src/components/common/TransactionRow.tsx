import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { formatMoney } from '@finance/engine';
import type { Transaction } from '@finance/engine';
import { shortDate } from '../../lib/format';

/** Same row markup the prototype used, now driven by real ledger rows. */
export function TransactionRow({ t }: { t: Transaction }) {
  const income = t.type === 'income';
  return (
    <div className="tx-row">
      <div className={`tx-icon ${income ? 'income-bg' : 'expense-bg'}`}>{income ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}</div>
      <div className="tx-name">
        <strong>{t.description}</strong>
        <small>
          {t.account} · {t.category} · {t.scope}
        </small>
      </div>
      <span className="tx-date">{shortDate(t.date)}</span>
      <strong className={income ? 'green' : ''}>
        {income ? '+' : '−'}
        {formatMoney(t.amount, t.currency)}
      </strong>
    </div>
  );
}
