import { RotateCcw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { describeError } from '../../lib/describeError';
import { useI18n } from '../../i18n';

/** Shared loading / error presentation for every query-backed panel. */
export function QueryLoading({ label }: { label: string }) {
  return (
    <div className="empty-state">
      <Loader2 size={22} className="spin" />
      <h2>{label}</h2>
    </div>
  );
}

export function QueryError({ error }: { error: unknown }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const described = describeError(error);
  const detail = described.detailKey ? t(described.detailKey) : described.rawDetail;
  return (
    <div className="empty-state">
      <AlertTriangle size={22} />
      <h2>{t(described.titleKey)}</h2>
      {detail && <p>{detail}</p>}
      {described.hintKey && <p className="muted">{t(described.hintKey)}</p>}
      <button className="outline" style={{ alignSelf: 'center', marginTop: 10 }} onClick={() => queryClient.invalidateQueries()}>
        <RotateCcw size={14} /> {t('common.retry')}
      </button>
    </div>
  );
}
