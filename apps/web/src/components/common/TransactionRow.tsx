import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Clock3, RotateCcw } from 'lucide-react';
import { formatMoney } from '@finance/engine';
import type { Transaction } from '@finance/engine';
import { shortDate } from '../../lib/format';
import { useI18n } from '../../i18n';

/** Render amount semantics without pretending non-cashflow rows are expenses. */
export function TransactionRow({ t: transaction }: { t: Transaction }) {
  const { t, locale } = useI18n();
  const scopeKey = transaction.scope === 'business' ? 'scope.business' : transaction.scope === 'mixed' ? 'modal.mixed' : 'scope.personal';

  const isIncome = transaction.type === 'income';
  const isRefund = transaction.type === 'refund';
  const isExpense = transaction.type === 'expense';
  const isPending = transaction.type === 'pending' || transaction.type === 'cardHold';
  const isTransferLike = ['transfer', 'currencyExchange', 'reconciliation'].includes(transaction.type);

  const positive = isIncome || isRefund;
  const icon = isRefund ? <RotateCcw size={16} /> : isPending ? <Clock3 size={16} /> : isTransferLike ? <ArrowLeftRight size={16} /> : positive ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />;
  const iconClass = positive ? 'income-bg' : isExpense ? 'expense-bg' : 'neutral-bg';
  const amountPrefix = positive ? '+' : isExpense ? '−' : '';
  const amountClass = positive ? 'green' : isExpense ? '' : 'muted amount-neutral';

  return (
    <div className="tx-row">
      <div className={`tx-icon ${iconClass}`}>{icon}</div>
      <div className="tx-name">
        <strong>{transaction.description}</strong>
        <small>
          {transaction.account} · {transaction.category} · {t(scopeKey)}
        </small>
      </div>
      <span className="tx-date">{shortDate(transaction.date, locale)}</span>
      <strong className={amountClass}>
        {amountPrefix}
        {formatMoney(transaction.amount, transaction.currency)}
      </strong>
    </div>
  );
}
