import { AlertTriangle, Loader2 } from 'lucide-react';
import { describeError } from '../../lib/describeError';

/** Shared loading / error presentation for every query-backed panel. */
export function QueryLoading({ label = 'Loading from your Google Sheet…' }: { label?: string }) {
  return (
    <div className="empty-state">
      <Loader2 size={22} className="spin" />
      <h2>{label}</h2>
    </div>
  );
}

export function QueryError({ error }: { error: unknown }) {
  const described = describeError(error);
  return (
    <div className="empty-state">
      <AlertTriangle size={22} />
      <h2>{described.title}</h2>
      <p>{described.detail}</p>
      {described.hint && <p className="muted">{described.hint}</p>}
    </div>
  );
}
