import { ChevronRight } from 'lucide-react';
import { formatCents, isOpenStatus } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { usePending } from '../../hooks/queries';
import { initials, shortDate } from '../../lib/format';
import { QueryLoading } from '../common/QueryState';
import type { PageKey } from '../../app/router';
import { useI18n } from '../../i18n';

const OPEN = ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'];

export function PendingPanel({ data, onNavigate }: { data: DashboardPayload; onNavigate: (p: PageKey) => void }) {
  const { t, locale } = useI18n();
  const pending = usePending();
  const eur = data.pendingByCurrency.EUR;
  const usd = data.pendingByCurrency.USD;
  const open = (pending.data ?? []).filter((p) => isOpenStatus(p.status));

  return (
    <div className="panel pending">
      <div className="panel-head">
        <div>
          <span className="label">{t('pending.label')}</span>
          <h2>{t('pending.title')}</h2>
        </div>
        <button className="link" onClick={() => onNavigate('Business')}>
          {t('pending.viewAll')} <ChevronRight size={15} />
        </button>
      </div>
      <div className="pending-total">
        {t('pending.outstandingEur', { value: eur ? formatCents(eur, 'EUR') : formatCents(0, 'EUR') })}
        <span>{usd ? t('pending.withUsd', { value: formatCents(usd, 'USD') }) : t('pending.noUsd')}</span>
      </div>
      {pending.isLoading ? (
        <QueryLoading label={t('pending.loading')} />
      ) : (
        open.slice(0, 2).map((p, i) => (
          <div className="person" key={p.id}>
            <span className={`person-icon ${i ? 'warm' : ''}`}>{initials(p.client)}</span>
            <div>
              <strong>{p.client}</strong>
              <small>
                {t('pending.added', { date: shortDate(p.addedAt, locale) })} · {t('pending.waiting', { days: p.daysWaiting })} ·{' '}
                {formatCents(p.amountCents, p.currency)}
              </small>
            </div>
            <span className="status">{t('common.pendingStatus')}</span>
          </div>
        ))
      )}
      <button className="outline" onClick={() => onNavigate('Business')}>
        {t('pending.manage')} <ChevronRight size={15} />
      </button>
    </div>
  );
}
