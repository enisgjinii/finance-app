import { useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import type { TransactionType } from '@finance/engine';
import type { PageProps } from '../app/router';
import { useTransactions } from '../hooks/queries';
import { TransactionRow } from '../components/common/TransactionRow';
import { QueryError, QueryLoading } from '../components/common/QueryState';
import { monthLabel } from '../lib/format';

const PAGE_SIZE = 50;
const TYPE_LABEL: Record<string, string> = {
  income: 'Income',
  expense: 'Expense',
  transfer: 'Transfer',
  refund: 'Refund',
  pending: 'Pending',
  reconciliation: 'Reconciliation',
  currencyExchange: 'Currency exchange',
  cardHold: 'Card hold',
};

export function TransactionsPage({ query, onAdd }: PageProps) {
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
          <span className="label">Review and manage</span>
          <h2>Transactions</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          Add transaction
        </button>
      </div>
      <div className="toolbar">
        <div className="search inline">
          <Search size={16} />
          <input value={query} readOnly placeholder="Search from the top bar" />
        </div>
        <select className="filter" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>
          <option value="">All months</option>
          {(facets?.months ?? []).map((m) => (
            <option key={m} value={m}>
              {monthLabel(m)}
            </option>
          ))}
        </select>
        <select className="filter" value={account} onChange={(e) => { setAccount(e.target.value); setPage(1); }}>
          <option value="">All accounts</option>
          {(facets?.accounts ?? []).map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select className="filter" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
          <option value="">All categories</option>
          {(facets?.categories ?? []).map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select className="filter" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
          <option value="">All types</option>
          {(facets?.types ?? []).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t] ?? t}
            </option>
          ))}
        </select>
      </div>
      <div className="panel table">
        {result.isPending ? (
          <QueryLoading label="Loading ledger rows…" />
        ) : result.isError ? (
          <QueryError error={result.error} />
        ) : result.data && result.data.items.length ? (
          <>
            {result.data.items.map((t) => (
              <TransactionRow t={t} key={t.id} />
            ))}
            <div className="pager">
              <button className="quiet" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft size={14} /> Previous
              </button>
              <span className="muted">
                Page {page} of {totalPages} · {result.data.total.toLocaleString()} rows match
              </span>
              <button className="quiet" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next <ChevronRight size={14} />
              </button>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <Search size={22} />
            <h2>No transactions found</h2>
            <p>Try a different search, month or filter combination.</p>
          </div>
        )}
      </div>
    </section>
  );
}
