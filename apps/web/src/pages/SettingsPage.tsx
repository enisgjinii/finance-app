import { useState } from 'react';
import { DATA_SOURCE } from '../lib/env';
import { readSettings, writeSettings } from '../lib/settings';
import type { PageProps } from '../app/router';

export function SettingsPage({ notify }: PageProps) {
  const [settings, setSettings] = useState(readSettings);

  const update = (patch: Parameters<typeof writeSettings>[0]) => {
    setSettings(writeSettings(patch));
    notify('Estimate settings saved locally');
  };

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">Control center</span>
          <h2>Settings</h2>
        </div>
      </div>
      <div className="settings-grid">
        <div className="panel setting">
          <span className="label">Data source</span>
          <h2>{DATA_SOURCE === 'sheets' ? 'Google Sheets · read-only' : 'Local mock data'}</h2>
          <p>
            {DATA_SOURCE === 'sheets'
              ? 'Every figure on this app is read live from “Finance Tracker — Master” through the Apps Script API. Writes are disabled until totals are verified.'
              : 'Mock mode is for UI development only. Set VITE_DATA_SOURCE=sheets in apps/web/.env.local to use real data.'}
          </p>
        </div>
        <div className="panel setting">
          <span className="label">Business profile</span>
          <h2>Enis Gjini B.I.</h2>
          <p>Individual business · Kosovo · Established 24 Sep 2026</p>
          <label>
            Invoice default currency
            <select value={settings.invoiceCurrency} onChange={(e) => update({ invoiceCurrency: e.target.value as 'EUR' | 'USD' })}>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label>
            Accountant monthly cost (€)
            <input
              type="number"
              defaultValue={settings.accountantMonthlyCents / 100}
              onBlur={(e) => update({ accountantMonthlyCents: Math.round(Number(e.target.value) * 100) || 0 })}
            />
          </label>
        </div>
        <div className="panel setting">
          <span className="label">Tax estimates</span>
          <h2>Configurable, never official</h2>
          <p>Tax rates and pension rules are stored as settings, not hidden in UI components.</p>
          <label>
            Income tax estimate (%)
            <input type="number" defaultValue={settings.taxRatePercent} onBlur={(e) => update({ taxRatePercent: Number(e.target.value) || 0 })} />
          </label>
          <label>
            Pension estimate (%)
            <input type="number" defaultValue={settings.pensionRatePercent} onBlur={(e) => update({ pensionRatePercent: Number(e.target.value) || 0 })} />
          </label>
        </div>
      </div>
    </section>
  );
}
