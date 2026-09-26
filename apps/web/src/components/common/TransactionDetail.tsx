import { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Ban, Copy, FileText, Link2, Paperclip, Pencil, X } from 'lucide-react';
import { formatCents } from '@finance/engine';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { shortDate } from '../../lib/format';
import { parseDriveId } from '../../lib/drive';
import { useAudit } from '../../hooks/queries';
import {
  useAttachReceipt,
  useDetachReceipt,
  useDuplicateTransaction,
  useUpdateTransaction,
  useVoidTransaction,
} from '../../hooks/mutations';
import { TransactionEditor } from './TransactionEditor';
import type { AuditEntryLike } from '../../lib/analytics-types';
import type { Transaction } from '../../lib/types';
import { newIdempotencyKey, resetIntentKey, stableIntentKey, versionGuard, type IntentKeyStore } from '../../lib/writeGuards';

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

const SCOPE_KEYS: Record<string, MessageKey> = {
  personal: 'scope.personal',
  business: 'scope.business',
  mixed: 'scope.mixed',
};

/** Only the built-in fallbacks get a translation; user categories show as typed. */
const CATEGORY_KEYS: Record<string, MessageKey> = { Other: 'category.other' };

const cents = (transaction: Transaction) => Math.round(transaction.amount * 100);

/**
 * Transaction detail. A void is offered instead of a delete, and the row is
 * never removed — see docs/write-model.md.
 */
export function TransactionDetail({ transaction, onClose }: { transaction: Transaction; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [editing, setEditing] = useState(false);
  const [confirmingVoid, setConfirmingVoid] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidKey, setVoidKey] = useState(() => newIdempotencyKey('web-tx-void'));
  const [attaching, setAttaching] = useState(false);
  const [driveInput, setDriveInput] = useState('');
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const intentKeys = useRef<IntentKeyStore>({});
  const attachKey = useRef<{ fileId: string; key: string } | null>(null);

  const voidTx = useVoidTransaction();
  const duplicate = useDuplicateTransaction();
  const update = useUpdateTransaction();
  const attach = useAttachReceipt();
  const detach = useDetachReceipt();
  // Filtered server-side: the panel never downloads the whole audit ledger.
  const audit = useAudit({ entityId: transaction.id, limit: 20 });

  const isLegacy = transaction.legacy === true;
  const isVoided = transaction.status !== undefined && transaction.status !== 'active';
  const editable = !isLegacy && !isVoided;
  const history: AuditEntryLike[] = (audit.data?.items ?? []).slice(0, 8);

  const onAttach = async (event: React.FormEvent) => {
    event.preventDefault();
    const fileId = parseDriveId(driveInput);
    if (!fileId) {
      setReceiptError(t('detail.receiptBadDriveId'));
      return;
    }
    setReceiptError(null);
    setAttaching(true);
    try {
      // Only the id is sent. Drive resolves the name, MIME type and size, so a
      // forged `mimeType` cannot land in the ledger.
      if (attachKey.current?.fileId !== fileId) attachKey.current = { fileId, key: newIdempotencyKey('web-receipt-attach') };
      await attach.mutateAsync({ id: transaction.id, fileId, ...versionGuard(transaction), idempotencyKey: attachKey.current.key });
      setDriveInput('');
      attachKey.current = null;
    } catch {
      // The mutation hook already reported the typed error.
    } finally {
      setAttaching(false);
    }
  };

  return (
    <>
      <AnimatePresence>
        <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            className="modal detail"
            role="dialog"
            aria-modal="true"
            aria-label={t('detail.title')}
            onClick={(event) => event.stopPropagation()}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
          >
            <div className="modal-head">
              <div>
                <span className="label">{t(TYPE_KEYS[transaction.type] ?? 'type.expense')}</span>
                <h2>{transaction.description}</h2>
              </div>
              <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
                <X size={18} />
              </button>
            </div>

            <dl className="detail-grid">
              <div>
                <dt>{t('editor.amount')}</dt>
                <dd>
                  {formatCents(cents(transaction), transaction.currency)}
                  {transaction.client ? <small> · {transaction.client}</small> : null}
                </dd>
              </div>
              <div>
                <dt>{t('editor.date')}</dt>
                <dd>{shortDate(transaction.date, locale)}</dd>
              </div>
              <div>
                <dt>{t('editor.account')}</dt>
                <dd>
                  {transaction.account}
                  {transaction.destinationAccount ? ` → ${transaction.destinationAccount}` : ''}
                </dd>
              </div>
              <div>
                <dt>{t('editor.category')}</dt>
                <dd>{t(CATEGORY_KEYS[transaction.category] ?? 'category.other')}</dd>
              </div>
              <div>
                <dt>{t('editor.scope')}</dt>
                <dd>{t(SCOPE_KEYS[transaction.scope] ?? 'scope.personal')}</dd>
              </div>
              {transaction.destinationAmount !== undefined && transaction.destinationCurrency && (
                <div>
                  <dt>{t('editor.destinationAmount')}</dt>
                  <dd>
                    {formatCents(Math.round(transaction.destinationAmount * 100), transaction.destinationCurrency)}
                    {transaction.appliedRate ? ` · ${transaction.appliedRate}` : ''}
                  </dd>
                </div>
              )}
              {transaction.project && (
                <div>
                  <dt>{t('editor.project')}</dt>
                  <dd>{transaction.project}</dd>
                </div>
              )}
              {transaction.note && (
                <div>
                  <dt>{t('editor.note')}</dt>
                  <dd>{transaction.note}</dd>
                </div>
              )}
              {transaction.syncVersion !== undefined && (
                <div>
                  <dt title={t('detail.syncVersionHint')}>{t('detail.syncVersion')}</dt>
                  <dd>{transaction.syncVersion}</dd>
                </div>
              )}
            </dl>

            {transaction.attachment && (
              <p className="receipt-row">
                <Paperclip size={14} /> {t('detail.attachedReceipt')}: {transaction.attachment.fileName}
                <span className="muted">
                  {' '}
                  ({transaction.attachment.mimeType}, {Math.round(transaction.attachment.size / 1024)} KB)
                </span>
                {editable && (
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      void detach
                        .mutateAsync({
                          id: transaction.id,
                          ...versionGuard(transaction),
                          idempotencyKey: stableIntentKey(intentKeys.current, 'web-receipt-detach', transaction.id),
                        })
                        .then(() => resetIntentKey(intentKeys.current, 'web-receipt-detach', transaction.id))
                        .catch(() => undefined)
                    }
                  >
                    {t('detail.detachReceipt')}
                  </button>
                )}
              </p>
            )}

            {isLegacy && <p className="notice">{t('detail.legacyNotice')}</p>}
            {isVoided && <p className="notice warn">{t('detail.voidedNotice')}</p>}
            {receiptError && (
              <p className="form-error" role="alert">
                {receiptError}
              </p>
            )}

            {confirmingVoid && (
              <div className="confirm">
                <p>{t('detail.voidConfirm')}</p>
                <label>
                  {t('detail.voidReason')}
                  <input value={voidReason} onChange={(event) => setVoidReason(event.target.value)} maxLength={500} />
                </label>
                <div className="row-actions">
                  <button type="button" className="outline" onClick={() => setConfirmingVoid(false)}>
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={voidTx.isPending}
                    onClick={() => {
                      void voidTx
                        .mutateAsync({ id: transaction.id, reason: voidReason.trim() || undefined, ...versionGuard(transaction), idempotencyKey: voidKey })
                        .then(() => {
                          setConfirmingVoid(false);
                          setVoidKey(newIdempotencyKey('web-tx-void'));
                        })
                        .catch(() => undefined);
                    }}
                  >
                    {voidTx.isPending ? t('editor.saving') : t('detail.void')}
                  </button>
                </div>
              </div>
            )}

            {editable && !transaction.attachment && (
              <form className="receipt-attach" onSubmit={(event) => void onAttach(event)}>
                <span className="label">
                  <Link2 size={13} /> {t('detail.attachReceipt')}
                </span>
                <p className="muted">{t('detail.receiptDriveHint')}</p>
                <div className="receipt-attach-row">
                  <input
                    value={driveInput}
                    onChange={(event) => setDriveInput(event.target.value)}
                    placeholder={t('detail.receiptDrivePlaceholder')}
                    aria-label={t('detail.receiptDrivePlaceholder')}
                    maxLength={400}
                  />
                  <button type="submit" className="outline" disabled={attaching || attach.isPending}>
                    {attaching || attach.isPending ? t('editor.saving') : t('detail.attachReceipt')}
                  </button>
                </div>
              </form>
            )}

            <div className="row-actions">
              {editable && (
                <>
                  <button type="button" className="outline" onClick={() => setEditing(true)}>
                    <Pencil size={14} /> {t('detail.edit')}
                  </button>
                  <button
                    type="button"
                    className="outline"
                    disabled={duplicate.isPending || update.isPending}
                    onClick={() =>
                      void duplicate
                        .mutateAsync({
                          source: transaction,
                          idempotencyKey: stableIntentKey(intentKeys.current, 'web-tx-duplicate', transaction.id),
                        })
                        .then(() => resetIntentKey(intentKeys.current, 'web-tx-duplicate', transaction.id))
                        .catch(() => undefined)
                    }
                  >
                    <Copy size={14} /> {t('detail.duplicate')}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setVoidKey(newIdempotencyKey('web-tx-void'));
                      setConfirmingVoid(true);
                    }}
                  >
                    <Ban size={14} /> {t('detail.void')}
                  </button>
                </>
              )}
            </div>

            <div className="detail-audit">
              <span className="label">
                <FileText size={13} /> {t('detail.audit')}
              </span>
              {audit.isPending ? (
                <p className="muted">{t('common.loading')}</p>
              ) : history.length ? (
                <ul>
                  {history.map((entry) => (
                    <li key={entry.id}>
                      <strong>{entry.action}</strong> · {shortDate(entry.at.slice(0, 10), locale)} · {entry.actor}
                      {entry.summary ? ` · ${entry.summary}` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t('detail.noAudit')}</p>
              )}
            </div>
          </motion.div>
        </motion.div>
      </AnimatePresence>

      {editing && <TransactionEditor editing={transaction} onClose={() => setEditing(false)} />}
    </>
  );
}
