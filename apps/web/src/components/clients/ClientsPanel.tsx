import { useMemo, useState } from 'react';
import { formatCents, sumCents, toCents } from '@finance/engine';
import { Plus, UserRound } from 'lucide-react';
import { useI18n } from '../../i18n';
import { Select } from '../common/Select';
import { SkeletonRows } from '../common/Skeleton';
import { QueryError } from '../common/QueryState';
import { useClients, useInvoices } from '../../hooks/queries';
import { newIdempotencyKey, useCreateClient } from '../../hooks/mutations';

/**
 * Client records with per-client revenue figures, derived from invoices.
 * Billed / paid / outstanding are summed from the invoice list, never cached
 * separately, so they can never disagree with the invoices themselves.
 */
export function ClientsPanel() {
  const { t } = useI18n();
  const clients = useClients();
  const invoices = useInvoices({ pageSize: 200 });
  const createClient = useCreateClient();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  const [defaultCurrency, setDefaultCurrency] = useState<'EUR' | 'USD'>('EUR');
  const [formError, setFormError] = useState<string | null>(null);
  const [key, setKey] = useState(() => newIdempotencyKey('web-client'));

  const totals = useMemo(() => {
    const map = new Map<string, { billed: number; paid: number; outstanding: number; count: number }>();
    for (const invoice of invoices.data?.items ?? []) {
      const entry = map.get(invoice.clientId) ?? { billed: 0, paid: 0, outstanding: 0, count: 0 };
      entry.billed += invoice.totalCents;
      entry.paid += invoice.amountPaidCents;
      entry.outstanding += invoice.remainingCents;
      entry.count += 1;
      map.set(invoice.clientId, entry);
    }
    return map;
  }, [invoices.data]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setFormError(t('editor.errorDescription'));
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setFormError(t('editor.errorDescription'));
    setFormError(null);
    try {
      await createClient.mutateAsync({
        name: name.trim(),
        company: company.trim() || undefined,
        email: email.trim() || undefined,
        country: country.trim() || undefined,
        defaultCurrency,
        idempotencyKey: key,
      });
      setName('');
      setCompany('');
      setEmail('');
      setCountry('');
      setAdding(false);
      setKey(newIdempotencyKey('web-client'));
    } catch {
      // Reported by the mutation hook.
    }
  };

  const rows = clients.data ?? [];
  const grandOutstanding = sumCents([...totals.values()].map((entry) => entry.outstanding));

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <span className="label">{t('clients.title')}</span>
          <h2>{t('clients.title')}</h2>
        </div>
        <button
          className="outline"
          onClick={() =>
            setAdding((open) => {
              if (!open) setKey(newIdempotencyKey('web-client'));
              return !open;
            })
          }
        >
          <Plus size={15} />
          {t('clients.create')}
        </button>
      </div>

      {adding && (
        <form className="form-grid" onSubmit={submit}>
          <label>
            {t('clients.name')}
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required />
          </label>
          <label>
            {t('clients.company')}
            <input value={company} onChange={(event) => setCompany(event.target.value)} maxLength={160} />
          </label>
          <label>
            {t('clients.email')}
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={200} />
          </label>
          <label>
            {t('clients.country')}
            <input value={country} onChange={(event) => setCountry(event.target.value)} maxLength={80} />
          </label>
          <label>
            {t('clients.defaultCurrency')}
            <Select
              block
              value={defaultCurrency}
              ariaLabel={t('clients.defaultCurrency')}
              onChange={(next) => setDefaultCurrency(next === 'USD' ? 'USD' : 'EUR')}
              options={[
                { value: 'EUR', label: 'EUR' },
                { value: 'USD', label: 'USD' },
              ]}
            />
          </label>
          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}
          <div className="row-actions wide">
            <button type="button" className="outline" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="primary" disabled={createClient.isPending}>
              {createClient.isPending ? t('editor.saving') : t('common.save')}
            </button>
          </div>
        </form>
      )}

      {clients.isPending ? (
        <SkeletonRows count={2} h={60} />
      ) : clients.isError ? (
        <QueryError error={clients.error} />
      ) : rows.length ? (
        <>
          <div className="client-grid">
            {rows.map((client) => {
              const entry = totals.get(client.id) ?? { billed: 0, paid: 0, outstanding: 0, count: 0 };
              const currency = client.defaultCurrency;
              return (
                <div className="client-card" key={client.id}>
                  <div className="tx-icon neutral-bg">
                    <UserRound size={16} />
                  </div>
                  <strong>{client.name}</strong>
                  {client.company && <small className="muted">{client.company}</small>}
                  {client.email && <small className="muted">{client.email}</small>}
                  <div className="client-figures">
                    <div>
                      <span className="label">{t('clients.totalBilled')}</span>
                      <strong>{formatCents(entry.billed, currency)}</strong>
                    </div>
                    <div>
                      <span className="label">{t('clients.totalPaid')}</span>
                      <strong>{formatCents(entry.paid, currency)}</strong>
                    </div>
                    <div>
                      <span className="label">{t('clients.outstanding')}</span>
                      <strong>{formatCents(entry.outstanding, currency)}</strong>
                    </div>
                    <div>
                      <span className="label">{t('clients.invoiceCount')}</span>
                      <strong>{entry.count}</strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="muted footer-note">
            {t('clients.outstanding')}: {formatCents(grandOutstanding, 'EUR')}
          </p>
        </>
      ) : (
        <div className="empty-state">
          <h2>{t('clients.empty')}</h2>
          <p>{t('clients.emptyBody')}</p>
        </div>
      )}
    </div>
  );
}

export { toCents };
