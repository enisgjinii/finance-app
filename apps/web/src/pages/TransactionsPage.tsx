import { useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { Select } from '../components/common/Select';
import { SkeletonRows } from '../components/common/Skeleton';
import { QueryError } from '../components/common/QueryState';
import { TransactionRow } from '../components/common/TransactionRow';
import { monthLabel, shortDate } from '../lib/format';
import { useTransactions } from '../hooks/queries';
import type { TransactionType } from '@finance/engine';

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

export function TransactionsPage({
  query,
  onQueryChange,
  onAdd,
  onOpenTransaction,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  onAdd: () => void;
  onOpenTransaction: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState('');
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [type, setType] = useState('');
  const [scope, setScope] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const result = useTransactions({
    page,
    pageSize: PAGE_SIZE,
    search: query || undefined,
    month: month || undefined,
    account: account || undefined,
    category: category || undefined,
    type: type || undefined,
    scope: scope || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
  });

  const facets = result.data?.facets;
  const totalPages = result.data ? Math.max(1, Math.ceil(result.data.total / PAGE_SIZE)) : 1;
  const reset = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setPage(1);
  };

  return (
    <section className="page">
      <div className="transactions-toolbar">
        <div className="transactions-toolbar-main">
          <div className="toolbar-search search inline">
            <Search size={16} />
            <input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={t('transactions.searchPlaceholder')}
              aria-label={t('transactions.searchPlaceholder')}
              type="search"
            />
          </div>
          <div className="filter-group">
        <Select
          value={month}
          ariaLabel={t('transactions.allMonths')}
          onChange={reset(setMonth)}
          options={[{ value: '', label: t('transactions.allMonths') }, ...(facets?.months ?? []).map((m) => ({ value: m, label: monthLabel(m, locale) }))]}
        />
        <Select
          value={account}
          ariaLabel={t('transactions.allAccounts')}
          onChange={reset(setAccount)}
          options={[{ value: '', label: t('transactions.allAccounts') }, ...(facets?.accounts ?? []).map((a) => ({ value: a, label: a }))]}
        />
        <Select
          value={category}
          ariaLabel={t('transactions.allCategories')}
          onChange={reset(setCategory)}
          options={[{ value: '', label: t('transactions.allCategories') }, ...(facets?.categories ?? []).map((c) => ({ value: c, label: c }))]}
        />
        <Select
          value={type}
          ariaLabel={t('transactions.allTypes')}
          onChange={reset(setType)}
          options={[
            { value: '', label: t('transactions.allTypes') },
            ...(facets?.types ?? []).map((txType) => ({ value: txType, label: t(TYPE_KEYS[txType] ?? 'type.expense') })),
          ]}
        />
        <Select
          value={scope}
          ariaLabel={t('transactions.allScopes')}
          onChange={reset(setScope)}
          options={[
            { value: '', label: t('transactions.allScopes') },
            { value: 'personal', label: t('modal.personal') },
            { value: 'business', label: t('modal.business') },
            { value: 'mixed', label: t('modal.mixed') },
          ]}
        />
          </div>
        </div>
        <div className="date-filters">
          <label>
            {t('transactions.from')}
            <input type="date" value={startDate} onChange={(event) => reset(setStartDate)(event.target.value)} max={endDate || undefined} />
          </label>
          <label>
            {t('transactions.to')}
            <input type="date" value={endDate} onChange={(event) => reset(setEndDate)(event.target.value)} min={startDate || undefined} />
          </label>
          {(startDate || endDate || month || account || category || type || scope) && (
            <button
              type="button"
              className="clear-filters"
              onClick={() => {
                setStartDate('');
                setEndDate('');
                setMonth('');
                setAccount('');
                setCategory('');
                setType('');
                setScope('');
                setPage(1);
              }}
            >
              {t('transactions.clearFilters')}
            </button>
          )}
        </div>
      </div>

      <div className="panel table">
        {result.isPending ? (
          <SkeletonRows count={6} />
        ) : result.isError ? (
          <QueryError error={result.error} />
        ) : result.data && result.data.items.length ? (
          <>
            {result.data.items.map((tx) => (
              <button type="button" className="tx-row-button" key={tx.id} onClick={() => onOpenTransaction(tx.id)}>
                <TransactionRow t={tx} />
              </button>
            ))}
            <div className="pager">
              <button className="quiet" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft size={14} /> {t('pager.previous')}
              </button>
              <span className="muted">
                {t('pager.info', { page, totalPages, total: result.data.total.toLocaleString(locale === 'sq' ? 'sq-AL' : 'en-GB') })}
                {result.isFetching ? ` · ${t('common.loading')}` : ''}
              </span>
              <button className="quiet" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                {t('pager.next')} <ChevronRight size={14} />
              </button>
            </div>
            <p className="muted footer-note">
              {t('transactions.legacyNote')} {shortDate(result.data.items[result.data.items.length - 1].date, locale)}
            </p>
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

export type { TransactionType };
