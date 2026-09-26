import { useEffect, useMemo, useState } from 'react';
import { Ban, Copy, FileText, Plus, Printer, Trash2 } from 'lucide-react';
import { buildLineItem, calculateInvoiceTotals, formatCents, toCents } from '@finance/engine';
import { useI18n } from '../i18n';
import { Select } from '../components/common/Select';
import { SkeletonRows } from '../components/common/Skeleton';
import { QueryError } from '../components/common/QueryState';
import { shortDate } from '../lib/format';
import { useClients, useInvoices, useSettings } from '../hooks/queries';
import {
  useCancelInvoice,
  useCreateInvoice,
  useDuplicateInvoice,
  newIdempotencyKey,
  useRecordInvoicePayment,
} from '../hooks/mutations';
import type { InvoiceLineInput } from '../hooks/mutations';
import type { MessageKey } from '../i18n/en';
import type { Invoice, InvoiceStatus } from '../lib/types';

const STATUS_KEYS: Record<InvoiceStatus, MessageKey> = {
  draft: 'invoices.statusDraft',
  sent: 'invoices.statusSent',
  viewed: 'invoices.statusViewed',
  partially_paid: 'invoices.statusPartial',
  paid: 'invoices.statusPaid',
  overdue: 'invoices.statusOverdue',
  cancelled: 'invoices.statusCancelled',
};

type DraftLine = { description: string; quantity: string; unitPrice: string; taxRatePercent: string };

const emptyLine = (): DraftLine => ({ description: '', quantity: '1', unitPrice: '', taxRatePercent: '0' });

export function InvoicesPage() {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState('');
  const [clientId, setClientId] = useState('');
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Invoice | null>(null);
  const [paying, setPaying] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const invoices = useInvoices({ pageSize: 100, status: status || undefined, clientId: clientId || undefined });
  const clients = useClients();
  const settings = useSettings();
  const createInvoice = useCreateInvoice();
  const recordPayment = useRecordInvoicePayment();
  const cancelInvoice = useCancelInvoice();
  const duplicateInvoice = useDuplicateInvoice();

  const [clientName, setClientName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [currency, setCurrency] = useState<'EUR' | 'USD'>('EUR');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState('');
  const [discount, setDiscount] = useState('0');
  const [lines, setLines] = useState<DraftLine[]>([emptyLine()]);
  const [notes, setNotes] = useState('');
  const [instructions, setInstructions] = useState('');
  const [sendNow, setSendNow] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [key, setKey] = useState(() => newIdempotencyKey('web-invoice'));

  // Keep the selected invoice fresh as the list refetches after a write.
  useEffect(() => {
    if (!selected) return;
    const fresh = (invoices.data?.items ?? []).find((invoice) => invoice.id === selected.id);
    if (fresh) setSelected(fresh);
  }, [invoices.data, selected?.id]);

  const draftItems: InvoiceLineInput[] = useMemo(
    () =>
      lines
        .filter((line) => line.description.trim() && Number(line.quantity) > 0 && Number(line.unitPrice) > 0)
        .map((line) => ({
          description: line.description.trim(),
          quantityMilli: Math.round(Number(line.quantity) * 1000),
          unitPriceCents: toCents(Number(line.unitPrice)),
          taxRateBasisPoints: Math.round(Number(line.taxRatePercent || 0) * 100),
        })),
    [lines],
  );
  /** Same engine code the server runs, so the preview cannot disagree with the stored total. */
  const preview = useMemo(
    () => calculateInvoiceTotals(draftItems.map((line, index) => buildLineItem(line, index)), toCents(Number(discount) || 0)),
    [draftItems, discount],
  );

  const resetForm = () => {
    setClientName('');
    setEmail('');
    setCompany('');
    setIssueDate(new Date().toISOString().slice(0, 10));
    setDueDate('');
    setDiscount('0');
    setLines([emptyLine()]);
    setNotes('');
    setInstructions('');
    setSendNow(false);
    setFormError(null);
    setKey(newIdempotencyKey('web-invoice'));
  };

  const submit = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (!clientName.trim()) return setFormError(t('invoices.clientRequired'));
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setFormError(t('editor.errorDescription'));
    if (!draftItems.length) return setFormError(t('invoices.linesRequired'));
    setFormError(null);
    try {
      const created = await createInvoice.mutateAsync({
        clientName: clientName.trim(),
        clientId: clientId || undefined,
        clientEmail: email.trim() || undefined,
        clientCompany: company.trim() || undefined,
        currency,
        issueDate,
        dueDate: dueDate || undefined,
        lineItems: draftItems,
        discountCents: toCents(Number(discount) || 0),
        notes: notes.trim() || undefined,
        paymentInstructions: instructions.trim() || undefined,
        status: sendNow ? 'sent' : 'draft',
        idempotencyKey: key,
      });
      resetForm();
      setCreating(false);
      setSelected(created);
    } catch {
      // Reported by the mutation hook.
    }
  };

  /**
   * Every status the engine can return has a label. An unknown value falls back
   * to the raw value rather than a blank cell, and the typed map means a new
   * engine status fails the typecheck until it is translated.
   */
  const statusLabel = (value: InvoiceStatus | string): string => {
    const key = STATUS_KEYS[value as InvoiceStatus];
    return key ? t(key) : String(value);
  };

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('invoices.eyebrow')}</span>
          <h2>{t('invoices.title')}</h2>
        </div>
        <button className="primary" onClick={() => setCreating((open) => !open)}>
          <Plus size={17} />
          {t('invoices.create')}
        </button>
      </div>

      <div className="toolbar">
        <Select
          value={status}
          ariaLabel={t('invoices.status')}
          onChange={setStatus}
          options={[
            { value: '', label: t('invoices.all') },
            ...(Object.keys(STATUS_KEYS) as InvoiceStatus[]).map((value) => ({ value, label: statusLabel(value) })),
          ]}
        />
        <Select
          value={clientId}
          ariaLabel={t('invoices.client')}
          onChange={setClientId}
          options={[{ value: '', label: t('invoices.all') }, ...(clients.data ?? []).map((client) => ({ value: client.id, label: client.name }))]}
        />
        {invoices.data && (
          <span className="muted">
            {t('invoices.billed')} {formatCents(invoices.data.totals.billedCents, 'EUR')} · {t('invoices.outstanding')}{' '}
            {formatCents(invoices.data.totals.outstandingCents, 'EUR')}
          </span>
        )}
      </div>

      {creating && (
        <form className="panel" onSubmit={submit}>
          <div className="panel-head">
            <div>
              <span className="label">{t('invoices.create')}</span>
              <h2>{t('invoices.lineItems')}</h2>
            </div>
          </div>
          <div className="form-grid">
            <label>
              {t('invoices.client')}
              <input value={clientName} onChange={(event) => setClientName(event.target.value)} maxLength={120} required />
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
              {t('editor.currency')}
              <Select
                block
                value={currency}
                ariaLabel={t('editor.currency')}
                onChange={(next) => setCurrency(next === 'USD' ? 'USD' : 'EUR')}
                options={[
                  { value: 'EUR', label: 'EUR' },
                  { value: 'USD', label: 'USD' },
                ]}
              />
            </label>
            <label>
              {t('invoices.issueDate')}
              <input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} />
            </label>
            <label>
              {t('invoices.dueDate')}
              <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </label>
          </div>

          <div className="line-items">
            <div className="line-head">
              <span>{t('invoices.description')}</span>
              <span>{t('invoices.quantity')}</span>
              <span>{t('invoices.unitPrice')}</span>
              <span>{t('invoices.taxRate')}</span>
              <span>{t('invoices.lineTotal')}</span>
              <span />
            </div>
            {lines.map((line, index) => {
              const lineTotal = buildLineItem(
                { description: line.description || 'x', quantityMilli: Math.round(Number(line.quantity || 0) * 1000), unitPriceCents: toCents(Number(line.unitPrice || 0)), taxRateBasisPoints: Math.round(Number(line.taxRatePercent || 0) * 100) },
                index,
              ).lineTotalCents;
              return (
                <div className="line-row" key={index}>
                  <input
                    value={line.description}
                    onChange={(event) => setLines((current) => current.map((row, i) => (i === index ? { ...row, description: event.target.value } : row)))}
                    maxLength={200}
                    placeholder={t('invoices.description')}
                  />
                  <input
                    value={line.quantity}
                    onChange={(event) => setLines((current) => current.map((row, i) => (i === index ? { ...row, quantity: event.target.value } : row)))}
                    inputMode="decimal"
                  />
                  <input
                    value={line.unitPrice}
                    onChange={(event) => setLines((current) => current.map((row, i) => (i === index ? { ...row, unitPrice: event.target.value } : row)))}
                    inputMode="decimal"
                    placeholder="0.00"
                  />
                  <input
                    value={line.taxRatePercent}
                    onChange={(event) => setLines((current) => current.map((row, i) => (i === index ? { ...row, taxRatePercent: event.target.value } : row)))}
                    inputMode="decimal"
                  />
                  <strong>{formatCents(lineTotal, currency)}</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('invoices.removeLine')}
                    disabled={lines.length === 1}
                    onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
            <button type="button" className="outline" onClick={() => setLines((current) => [...current, emptyLine()])}>
              <Plus size={14} /> {t('invoices.addLine')}
            </button>
          </div>

          <div className="totals">
            <div>
              <span className="label">{t('invoices.subtotal')}</span>
              <strong>{formatCents(preview.subtotalCents, currency)}</strong>
            </div>
            <div>
              <span className="label">{t('invoices.tax')}</span>
              <strong>{formatCents(preview.taxCents, currency)}</strong>
            </div>
            <label>
              {t('invoices.discount')}
              <input value={discount} onChange={(event) => setDiscount(event.target.value)} inputMode="decimal" />
            </label>
            <div>
              <span className="label">{t('invoices.total')}</span>
              <strong>{formatCents(preview.totalCents, currency)}</strong>
            </div>
          </div>

          <div className="form-grid">
            <label>
              {t('invoices.paymentInstructions')}
              <input value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={2000} />
            </label>
            <label>
              {t('invoices.notes')}
              <input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} />
            </label>
          </div>

          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}

          <div className="row-actions">
            <button type="button" className="outline" onClick={() => setCreating(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="outline" disabled={createInvoice.isPending} onClick={() => void submit()}>
              {t('invoices.saveDraft')}
            </button>
            <button type="submit" className="primary" disabled={createInvoice.isPending}>
              {createInvoice.isPending ? t('editor.saving') : sendNow ? t('invoices.send') : t('invoices.saveDraft')}
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={sendNow} onChange={(event) => setSendNow(event.target.checked)} />
            <span>{t('invoices.send')}</span>
          </label>
        </form>
      )}

      {notice && (
        <p className="notice warn" role="alert">
          {notice}
        </p>
      )}

      <div className="panel table">
        {invoices.isPending ? (
          <SkeletonRows count={4} />
        ) : invoices.isError ? (
          <QueryError error={invoices.error} />
        ) : invoices.data?.items.length ? (
          invoices.data.items.map((invoice) => (
            <button type="button" className="tx-row-button" key={invoice.id} onClick={() => setSelected(invoice)}>
              <div className="tx-row">
                <div className="tx-icon neutral-bg">
                  <FileText size={16} />
                </div>
                <div className="tx-name">
                  <strong>
                    {invoice.invoiceNumber} · {invoice.clientName}
                  </strong>
                  <small>
                    {shortDate(invoice.issueDate, locale)} · {t('invoices.dueDate')} {shortDate(invoice.dueDate, locale)} · {statusLabel(invoice.status)}
                  </small>
                </div>
                <span className="tx-date">{statusLabel(invoice.status)}</span>
                <strong>{formatCents(invoice.remainingCents, invoice.currency)}</strong>
              </div>
            </button>
          ))
        ) : (
          <div className="empty-state">
            <FileText size={28} />
            <h2>{t('invoices.empty')}</h2>
            <p>{t('invoices.emptyBody')}</p>
            <button className="primary" onClick={() => setCreating(true)}>
              <Plus size={16} />
              {t('invoices.first')}
            </button>
          </div>
        )}
      </div>

      {selected && (
        <InvoiceDetail
          invoice={selected}
          business={{
            name: settings.data?.businessName ?? '',
            address: settings.data?.businessAddress ?? '',
            email: settings.data?.businessEmail ?? '',
            phone: settings.data?.businessPhone ?? '',
            taxId: settings.data?.businessTaxId ?? '',
            owner: settings.data?.ownerName ?? '',
          }}
          statusLabel={statusLabel}
          paying={paying}
          payAmount={payAmount}
          payMethod={payMethod}
          onPayAmount={setPayAmount}
          onPayMethod={setPayMethod}
          onTogglePaying={() => setPaying((open) => !open)}
          onClose={() => {
            setSelected(null);
            setPaying(false);
          }}
          onRecordPayment={async (createTransaction) => {
            try {
              await recordPayment.mutateAsync({
                id: selected.id,
                amountCents: toCents(Number(payAmount)),
                method: payMethod.trim() || undefined,
                createTransaction,
                expectedSyncVersion: selected.syncVersion,
                idempotencyKey: newIdempotencyKey('web-invoice-payment'),
              });
              setPaying(false);
              setPayAmount('');
            } catch (error) {
              setNotice((error as { code?: string }).code === 'version_conflict' ? t('errors.versionConflict.detail') : null);
            }
          }}
          onCancel={async () => {
            try {
              await cancelInvoice.mutateAsync({ id: selected.id, expectedSyncVersion: selected.syncVersion });
            } catch (error) {
              setNotice((error as { message?: string }).message ?? t('errors.validation.title'));
            }
          }}
          onDuplicate={async () => {
            try {
              const copy = await duplicateInvoice.mutateAsync({ id: selected.id });
              setSelected(copy);
            } catch {
              // Reported by the mutation hook.
            }
          }}
          onPrint={() => window.print()}
          busy={recordPayment.isPending || cancelInvoice.isPending || duplicateInvoice.isPending}
        />
      )}
    </section>
  );
}

/* ─────────────────────────── detail + print view ─────────────────────────── */

type Business = { name: string; address: string; email: string; phone: string; taxId: string; owner: string };

function InvoiceDetail({
  invoice,
  business,
  statusLabel,
  paying,
  payAmount,
  payMethod,
  onPayAmount,
  onPayMethod,
  onTogglePaying,
  onClose,
  onRecordPayment,
  onCancel,
  onDuplicate,
  onPrint,
  busy,
}: {
  invoice: Invoice;
  business: Business;
  statusLabel: (value: InvoiceStatus | string) => string;
  paying: boolean;
  payAmount: string;
  payMethod: string;
  onPayAmount: (value: string) => void;
  onPayMethod: (value: string) => void;
  onTogglePaying: () => void;
  onClose: () => void;
  onRecordPayment: (createTransaction: boolean) => Promise<void>;
  onCancel: () => Promise<void>;
  onDuplicate: () => Promise<void>;
  onPrint: () => void;
  busy: boolean;
}) {
  const { t, locale } = useI18n();
  const locked = invoice.status === 'paid' || invoice.status === 'cancelled';
  const isDraft = invoice.status === 'draft';
  const canCancel = invoice.status !== 'cancelled' && invoice.amountPaidCents === 0;

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal detail invoice-print" role="dialog" aria-modal="true" aria-label={invoice.invoiceNumber} onClick={(event) => event.stopPropagation()}>
        <div className="modal-head no-print">
          <div>
            <span className="label">{statusLabel(invoice.status)}</span>
            <h2>{invoice.invoiceNumber}</h2>
          </div>
          <div className="row-actions">
            <button className="outline" onClick={onPrint}>
              <Printer size={14} /> {t('invoices.print')}
            </button>
            <button className="quiet" onClick={onDuplicate} disabled={busy}>
              <Copy size={14} /> {t('invoices.duplicate')}
            </button>
            {canCancel && (
              <button className="danger" onClick={() => void onCancel()} disabled={busy}>
                <Ban size={14} /> {t('invoices.cancel')}
              </button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
              ×
            </button>
          </div>
        </div>

        {isDraft && <p className="notice no-print">{t('invoices.draftNotice')}</p>}
        {locked && <p className="notice no-print">{t('invoices.lockedNotice', { status: statusLabel(invoice.status) })}</p>}
        {invoice.linkedTransactionId && (
          <p className="muted no-print">{t('invoices.linkedTransaction')}: {invoice.linkedTransactionId}</p>
        )}

        {/* ── print layout: business identity comes from Settings, never hardcoded ── */}
        <div className="invoice-sheet">
          <header>
            <div>
              <h1>{t('invoices.invoiceTitle')}</h1>
              <strong>{business.name || business.owner}</strong>
              {business.address && <p>{business.address}</p>}
              {business.email && <p>{business.email}</p>}
              {business.phone && <p>{business.phone}</p>}
              {business.taxId && <p>{business.taxId}</p>}
            </div>
            <div className="invoice-meta">
              <div>
                <span className="label">{t('invoices.number')}</span>
                <strong>{invoice.invoiceNumber}</strong>
              </div>
              <div>
                <span className="label">{t('invoices.issueDate')}</span>
                <strong>{invoice.issueDate}</strong>
              </div>
              <div>
                <span className="label">{t('invoices.dueDate')}</span>
                <strong>{invoice.dueDate}</strong>
              </div>
              <div>
                <span className="label">{t('invoices.status')}</span>
                <strong>{statusLabel(invoice.status)}</strong>
              </div>
            </div>
          </header>

          <section className="invoice-billto">
            <span className="label">{t('invoices.to')}</span>
            <strong>{invoice.clientName}</strong>
            {invoice.clientCompany && <p>{invoice.clientCompany}</p>}
            {invoice.clientAddress && <p>{invoice.clientAddress}</p>}
            {invoice.clientEmail && <p>{invoice.clientEmail}</p>}
          </section>

          <table className="invoice-table">
            <thead>
              <tr>
                <th>{t('invoices.description')}</th>
                <th>{t('invoices.quantity')}</th>
                <th>{t('invoices.unitPrice')}</th>
                <th>{t('invoices.taxRate')}</th>
                <th>{t('invoices.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lineItems.map((item) => (
                <tr key={item.id}>
                  <td>{item.description}</td>
                  <td>{(item.quantityMilli / 1000).toLocaleString(locale === 'sq' ? 'sq-AL' : 'en-GB')}</td>
                  <td>{formatCents(item.unitPriceCents, invoice.currency)}</td>
                  <td>{(item.taxRateBasisPoints / 100).toFixed(2)}%</td>
                  <td>{formatCents(item.lineTotalCents, invoice.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="invoice-totals">
            <div>
              <span>{t('invoices.subtotal')}</span>
              <strong>{formatCents(invoice.subtotalCents, invoice.currency)}</strong>
            </div>
            <div>
              <span>{t('invoices.tax')}</span>
              <strong>{formatCents(invoice.taxCents, invoice.currency)}</strong>
            </div>
            <div>
              <span>{t('invoices.discount')}</span>
              <strong>−{formatCents(invoice.discountCents, invoice.currency)}</strong>
            </div>
            <div className="grand">
              <span>{t('invoices.total')}</span>
              <strong>{formatCents(invoice.totalCents, invoice.currency)}</strong>
            </div>
            <div>
              <span>{t('invoices.paid')}</span>
              <strong>{formatCents(invoice.amountPaidCents, invoice.currency)}</strong>
            </div>
            <div>
              <span>{t('invoices.remaining')}</span>
              <strong>{formatCents(invoice.remainingCents, invoice.currency)}</strong>
            </div>
          </div>

          {(invoice.notes || invoice.paymentInstructions) && (
            <footer>
              {invoice.paymentInstructions && (
                <p>
                  <strong>{t('invoices.paymentInstructions')}</strong> {invoice.paymentInstructions}
                </p>
              )}
              {invoice.notes && (
                <p>
                  <strong>{t('invoices.notes')}</strong> {invoice.notes}
                </p>
              )}
            </footer>
          )}
        </div>

        {invoice.payments && invoice.payments.length > 0 && (
          <details className="no-print">
            <summary>
              {t('invoices.payments')} ({invoice.payments.length})
            </summary>
            <ul>
              {invoice.payments.map((payment) => (
                <li key={payment.id}>
                  {payment.paidOn} · {formatCents(payment.amountCents, invoice.currency)}
                  {payment.method ? ` · ${payment.method}` : ''}
                </li>
              ))}
            </ul>
          </details>
        )}

        <div className="row-actions no-print">
          {!isDraft && !locked && invoice.remainingCents > 0 && (
            <button className="outline" onClick={onTogglePaying}>
              {t('invoices.recordPayment')}
            </button>
          )}
        </div>

        {paying && (
          <div className="confirm wide no-print">
            <p>{t('invoices.remaining')}: {formatCents(invoice.remainingCents, invoice.currency)}</p>
            <label>
              {t('invoices.paymentAmount')}
              <input value={payAmount} onChange={(event) => onPayAmount(event.target.value)} inputMode="decimal" placeholder="0.00" max={invoice.remainingCents / 100} />
            </label>
            <label>
              {t('invoices.paymentMethod')}
              <input value={payMethod} onChange={(event) => onPayMethod(event.target.value)} maxLength={60} />
            </label>
            <label className="check">
              <input type="checkbox" defaultChecked />
              <span>{t('pending.createTransaction')}</span>
            </label>
            <div className="row-actions">
              <button className="outline" onClick={onTogglePaying}>
                {t('common.cancel')}
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={(event) => {
                  const form = event.currentTarget.closest('.confirm') as HTMLElement;
                  const checked = form.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ?? true;
                  void onRecordPayment(checked);
                }}
              >
                {busy ? t('editor.saving') : t('invoices.recordPayment')}
              </button>
            </div>
          </div>
        )}

        <p className="muted no-print">{t('invoices.printHint')}</p>
      </div>
    </div>
  );
}
