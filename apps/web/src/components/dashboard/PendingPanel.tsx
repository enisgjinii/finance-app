import { ChevronRight } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { usePending } from '../../hooks/queries';
import { initials } from '../../lib/format';
import { QueryLoading } from '../common/QueryState';
import type { PageKey } from '../../app/router';

export function PendingPanel({ data, onNavigate }: { data: DashboardPayload; onNavigate: (p: PageKey) => void }) {
  const pending = usePending();
  const eur = data.pendingByCurrency.EUR;
  const usd = data.pendingByCurrency.USD;
  const open = (pending.data ?? []).filter((p) => ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'].includes(p.status.toLowerCase()));

  return (
    <div className="panel pending">
      <div className="panel-head">
        <div>
          <span className="label">Needs attention</span>
          <h2>Pending payments</h2>
        </div>
        <button className="link" onClick={() => onNavigate('Business')}>
          View all <ChevronRight size={15} />
        </button>
      </div>
      <div className="pending-total">
        {eur ? formatCents(eur, 'EUR') : '€0.00'}{' '}
        <span>EUR outstanding{usd ? ` · ${formatCents(usd, 'USD')} USD` : ' · no USD pending'}</span>
      </div>
      {pending.isLoading ? (
        <QueryLoading label="Loading pending payments…" />
      ) : (
        open.slice(0, 2).map((p, i) => (
          <div className="person" key={p.id}>
            <span className={`person-icon ${i ? 'warm' : ''}`}>{initials(p.client)}</span>
            <div>
              <strong>{p.client}</strong>
              <small>
                Added {p.addedAt} · waiting {p.daysWaiting} days · {formatCents(p.amountCents, p.currency)}
              </small>
            </div>
            <span className="status">Pending</span>
          </div>
        ))
      )}
      <button className="outline" onClick={() => onNavigate('Business')}>
        Manage payments <ChevronRight size={15} />
      </button>
    </div>
  );
}
