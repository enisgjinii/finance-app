import { FileText, Plus } from 'lucide-react';
import type { PageProps } from '../app/router';
import { useI18n } from '../i18n';

export function InvoicesPage({ notify }: PageProps) {
  const { t } = useI18n();
  const comingSoon = () => notify(t('toast.phaseLocked'));
  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('invoices.eyebrow')}</span>
          <h2>{t('invoices.title')}</h2>
        </div>
        <button className="primary" onClick={comingSoon}>
          <Plus size={17} />
          {t('invoices.create')}
        </button>
      </div>
      <div className="empty-state">
        <FileText size={28} />
        <h2>{t('invoices.ready')}</h2>
        <p>{t('invoices.body')}</p>
        <button className="primary" onClick={comingSoon}>
          <Plus size={16} />
          {t('invoices.first')}
        </button>
      </div>
    </section>
  );
}
