import { ChevronRight, Receipt, Settings } from 'lucide-react';
import { NAV_PAGES, type PageKey } from '../../app/router';
import { useI18n } from '../../i18n';

/** Sidebar shell exactly as the prototype rendered it: brand, workspace, main nav, bottom actions. */
export function Sidebar({ page, onNavigate }: { page: PageKey; onNavigate: (p: PageKey) => void }) {
  const { t } = useI18n();
  return (
    <aside>
      <div className="brand">
        <div className="brandmark">F</div>
        <div>
          <b>{t('brand.name')}</b>
          <span>Enis Gjini B.I.</span>
        </div>
      </div>
      <div className="workspace">
        <span className="avatar">EG</span>
        <span>{t('sidebar.workspace')}</span>
        <ChevronRight size={14} />
      </div>
      <nav>
        {NAV_PAGES.map(({ key, labelKey, Icon }) => (
          <button type="button" aria-current={page === key ? 'page' : undefined} className={page === key ? 'active' : ''} onClick={() => onNavigate(key)} key={key}>
            <Icon size={17} />
            {t(labelKey)}
          </button>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <button type="button" onClick={() => onNavigate('Invoices')}>
          <Receipt size={17} />
          {t('nav.invoices')}
        </button>
        <button type="button" onClick={() => onNavigate('Settings')}>
          <Settings size={17} />
          {t('nav.settings')}
        </button>
      </div>
    </aside>
  );
}
