import { useState } from 'react';
import { DATA_SOURCE } from '../lib/env';
import { readSettings, writeSettings } from '../lib/settings';
import type { PageProps } from '../app/router';
import { LOCALES, useI18n } from '../i18n';
import { useTheme } from '../lib/theme';

export function SettingsPage({ notify }: PageProps) {
  const { t, locale, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  const [settings, setSettings] = useState(readSettings);

  const update = (patch: Parameters<typeof writeSettings>[0]) => {
    setSettings(writeSettings(patch));
    notify(t('settings.savedToast'));
  };

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('settings.eyebrow')}</span>
          <h2>{t('settings.title')}</h2>
        </div>
      </div>
      <div className="settings-grid">
        <div className="panel setting">
          <span className="label">{t('settings.language')}</span>
          <div className="scope-tabs" style={{ marginTop: 10 }}>
            {LOCALES.map((option) => (
              <button key={option.code} className={locale === option.code ? 'selected' : ''} onClick={() => setLocale(option.code)}>
                {option.label}
              </button>
            ))}
          </div>
          <p className="muted">{t('settings.languageBody')}</p>
        </div>
        <div className="panel setting">
          <span className="label">{t('settings.appearance')}</span>
          <div className="scope-tabs" style={{ marginTop: 10 }}>
            <button className={theme === 'light' ? 'selected' : ''} onClick={() => setTheme('light')}>
              {t('settings.light')}
            </button>
            <button className={theme === 'dark' ? 'selected' : ''} onClick={() => setTheme('dark')}>
              {t('settings.dark')}
            </button>
          </div>
          <p className="muted">{t('settings.themeBody')}</p>
        </div>
        <div className="panel setting">
          <span className="label">{t('settings.dataSource')}</span>
          <h2>{DATA_SOURCE === 'sheets' ? t('settings.modeSheets') : t('settings.modeMock')}</h2>
          <p>{DATA_SOURCE === 'sheets' ? t('settings.modeSheetsBody') : t('settings.modeMockBody')}</p>
        </div>
        <div className="panel setting">
          <span className="label">{t('settings.profile')}</span>
          <h2>Enis Gjini B.I.</h2>
          <p>{t('settings.profileBody')}</p>
          <label>
            {t('settings.invoiceCurrency')}
            <select value={settings.invoiceCurrency} onChange={(e) => update({ invoiceCurrency: e.target.value as 'EUR' | 'USD' })}>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label>
            {t('settings.accountant')}
            <input
              type="number"
              defaultValue={settings.accountantMonthlyCents / 100}
              onBlur={(e) => update({ accountantMonthlyCents: Math.round(Number(e.target.value) * 100) || 0 })}
            />
          </label>
        </div>
        <div className="panel setting">
          <span className="label">{t('settings.taxEstimates')}</span>
          <h2>{t('settings.taxTitle')}</h2>
          <p>{t('settings.taxBody')}</p>
          <label>
            {t('settings.taxRate')}
            <input type="number" defaultValue={settings.taxRatePercent} onBlur={(e) => update({ taxRatePercent: Number(e.target.value) || 0 })} />
          </label>
          <label>
            {t('settings.pensionRate')}
            <input type="number" defaultValue={settings.pensionRatePercent} onBlur={(e) => update({ pensionRatePercent: Number(e.target.value) || 0 })} />
          </label>
        </div>
      </div>
    </section>
  );
}
