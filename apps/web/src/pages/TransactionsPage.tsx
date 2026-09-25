import { useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import type { TransactionType } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useTransactions } from '../hooks/queries';
import { TransactionRow } from '../components/common/TransactionRow';
import { QueryError, QueryLoading } from '../components/common/QueryState';
import { monthLabel } from '../lib/format';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/en';

const PAGE_SIZE = 50;
const TYPE_KEYS: Record<string, MessageKey> = {
  income: 'type.income',
  expense: 'type.expense',
  transfer: 'type.transfer',
  refund: 'type.refund',
  pending: 'type.pending',
  reconciliation: 'type.reconciliation',
  currencyExchange: 'type.currencyExchange',
  cardHold: 'type.cardHold',
};

export function TransactionsPage({ query, onAdd }: PageProps) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState('');
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [type, setType] = useState('');

  const result = useTransactions({
    page,
    pageSize: PAGE_SIZE,
    search: query || undefined,
    month: month || undefined,
    account: account || undefined,
    category: category || undefined,
    type: (type || undefined) as TransactionType | undefined,
  });

  const facets = result.data?.facets;
  const totalPages = result.data ? Math.max(1, Math.ceil(result.data.total / PAGE_SIZE)) : 1;

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('transactions.eyebrow')}</span>
          <h2>{t('nav.transactions')}</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          {t('actions.addTransaction')}
        </button>
      </div>
      <div className="toolbar">
        <div className="search inline">
          <Search size={16} />
          <input value={query} readOnly placeholder={t('transactions.searchPlaceholder')} />
        </div>
        <select className="filter" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>
          <option value="">{t('transactions.allMonths')}</option>
          {(facets?.months ?? []).map((m) => (
            <option key={m} value={m}>
              {monthLabel(m, locale)}
            </option>
          ))}
        </select>
        <select className="filter" value={account} onChange={(e) => { setAccount(e.target.value); setPage(1); }}>
          <option value="">{t('transactions.allAccounts')}</option>
          {(facets?.accounts ?? []).map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select className="filter" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
          <option value="">{t('transactions.allCategories')}</option>
          {(facets?.categories ?? []).map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select className="filter" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
          <option value="">{t('transactions.allTypes')}</option>
          {(facets?.types ?? []).map((txType) => (
            <option key={txType} value={txType}>
              {TYPE_KEYS[txType] ? t(TYPE_KEYS[txType]) : txType}
            </option>
          ))}
        </select>
      </div>
      <div className="panel table">
        {result.isPending ? (
          <QueryLoading label={t('transactions.loading')} />
        ) : result.isError ? (
          <QueryError error={result.error} />
        ) : result.data && result.data.items.length ? (
          <>
            {result.data.items.map((tx) => (
              <TransactionRow t={tx} key={tx.id} />
            ))}
            <div className="pager">
              <button className="quiet" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft size={14} /> {t('pager.previous')}
              </button>
              <span className="muted">{t('pager.info', { page, totalPages, total: result.data.total.toLocaleString(locale === 'sq' ? 'sq-AL' : 'en-GB') })}</span>
              <button className="quiet" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                {t('pager.next')} <ChevronRight size={14} />
              </button>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <Search size={22} />
            <h2>{t('transactions.emptyTitle')}</h2>
            <p>{t('transactions.emptyBody')}</p>
          </div>
        )}
      </div>
    </section>
  );
}
