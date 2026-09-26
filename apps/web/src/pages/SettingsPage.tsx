import { useEffect, useState } from 'react';
import { useI18n, LOCALES } from '../i18n';
import { Select } from '../components/common/Select';
import { useTheme } from '../lib/theme';
import { useAuthSession, useInvalidateSession } from '../hooks/useAuthSession';
import { signOut } from '../services/auth';
import { DATA_SOURCE } from '../lib/env';
import { useHealth, useSettings } from '../hooks/queries';
import { useUpdateSettings } from '../hooks/mutations';
import { describeError } from '../lib/describeError';
import { QueryError } from '../components/common/QueryState';

type Field = { key: string; value: string };

const toFields = (settings: Record<string, unknown> | undefined, keys: string[]): Field[] =>
  keys.map((key) => ({ key, value: settings ? String(settings[key] ?? '') : '' }));

const numeric = (value: string): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

export function SettingsPage({ notify }: { notify: (message: string) => void }) {
  const { t, locale, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  const session = useAuthSession();
  const invalidateSession = useInvalidateSession();
  const settings = useSettings();
  const health = useHealth();
  const update = useUpdateSettings();

  const [business, setBusiness] = useState<Field[]>([]);
  const [invoicing, setInvoicing] = useState<Field[]>([]);
  const [reserves, setReserves] = useState<Field[]>([]);

  useEffect(() => {
    if (!settings.data) return;
    const data = settings.data as unknown as Record<string, unknown>;
    setBusiness(toFields(data, ['ownerName', 'businessName', 'businessAddress', 'businessEmail', 'businessPhone', 'businessTaxId']));
    setInvoicing(toFields(data, ['invoicePrefix', 'invoiceNextNumber', 'defaultCurrency', 'defaultInvoiceDueDays', 'defaultTaxRateBasisPoints', 'locale', 'driveReceiptFolderId']));
    setReserves(toFields(data, ['accountantMonthlyCents', 'pensionReservePercent', 'taxReservePercent']));
  }, [settings.data]);

  const set = (group: 'business' | 'invoicing' | 'reserves', key: string, value: string) => {
    const setter = group === 'business' ? setBusiness : group === 'invoicing' ? setInvoicing : setReserves;
    setter((current) => current.map((field) => (field.key === key ? { ...field, value } : field)));
  };

  const valueOf = (group: 'business' | 'invoicing' | 'reserves', key: string) => {
    const rows = group === 'business' ? business : group === 'invoicing' ? invoicing : reserves;
    return rows.find((field) => field.key === key)?.value ?? '';
  };

  const save = async (group: 'business' | 'invoicing' | 'reserves') => {
    const rows = group === 'business' ? business : group === 'invoicing' ? invoicing : reserves;
    const patch: Record<string, unknown> = {};
    for (const field of rows) {
      if (group === 'reserves') {
        if (field.key === 'accountantMonthlyCents') patch[field.key] = Math.round((numeric(field.value) ?? 0) * 100);
        else patch[field.key] = numeric(field.value) ?? 0;
        continue;
      }
      if (field.key === 'invoiceNextNumber') {
        const parsed = Math.max(1, Math.round(Number(field.value) || 1));
        patch[field.key] = parsed;
        continue;
      }
      if (field.key === 'defaultInvoiceDueDays') {
        patch[field.key] = Math.min(365, Math.max(0, Math.round(Number(field.value) || 0)));
        continue;
      }
      if (field.key === 'defaultTaxRateBasisPoints') {
        // The form is in percent; the contract is basis points.
        patch[field.key] = Math.min(10000, Math.max(0, Math.round((Number(field.value) || 0) * 100)));
        continue;
      }
      patch[field.key] = field.value;
    }
    try {
      await update.mutateAsync(patch);
    } catch (error) {
      const described = describeError(error);
      notify(`${t(described.titleKey)}${described.rawDetail ? ` — ${described.rawDetail}` : ''}`);
    }
  };

  const lastRequestId = health.data ? 'see response header x-request-id' : '—';

  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">{t('settings.eyebrow')}</span>
          <h2>{t('settings.title')}</h2>
        </div>
      </div>

      <div className="settings-grid">
        {/* ── local UI preferences ── */}
        <div className="panel setting">
          <span className="label">{t('settings.language')}</span>
          <div className="scope-tabs" style={{ marginTop: 10 }}>
            {LOCALES.map((option) => (
              <button key={option.code} className={locale === option.code ? 'selected' : ''} onClick={() => setLocale(option.code)}>
                {option.label}
              </button>
            ))}
          </div>
          <p className="muted">{t('settings.storedLocally')}</p>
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
          <p className="muted">{t('settings.storedLocally')}</p>
        </div>

        {/* ── server-backed business identity ── */}
        <div className="panel setting wide">
          <span className="label">{t('settings.business')}</span>
          {settings.isPending ? (
            <p className="muted">{t('common.loading')}</p>
          ) : settings.isError ? (
            <QueryError error={settings.error} />
          ) : (
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                void save('business');
              }}
            >
              <label>
                {t('settings.ownerName')}
                <input value={valueOf('business', 'ownerName')} onChange={(event) => set('business', 'ownerName', event.target.value)} maxLength={120} />
              </label>
              <label>
                {t('settings.businessName')}
                <input value={valueOf('business', 'businessName')} onChange={(event) => set('business', 'businessName', event.target.value)} maxLength={160} />
              </label>
              <label className="wide">
                {t('settings.businessAddress')}
                <input value={valueOf('business', 'businessAddress')} onChange={(event) => set('business', 'businessAddress', event.target.value)} maxLength={2000} />
              </label>
              <label>
                {t('settings.businessEmail')}
                <input type="email" value={valueOf('business', 'businessEmail')} onChange={(event) => set('business', 'businessEmail', event.target.value)} maxLength={200} />
              </label>
              <label>
                {t('settings.businessPhone')}
                <input value={valueOf('business', 'businessPhone')} onChange={(event) => set('business', 'businessPhone', event.target.value)} maxLength={60} />
              </label>
              <label>
                {t('settings.businessTaxId')}
                <input value={valueOf('business', 'businessTaxId')} onChange={(event) => set('business', 'businessTaxId', event.target.value)} maxLength={60} />
              </label>
              <p className="muted wide">{t('settings.storedServer')}</p>
              <div className="row-actions wide">
                <button type="submit" className="primary" disabled={update.isPending}>
                  {update.isPending ? t('editor.saving') : t('settings.saveBusiness')}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* ── invoicing configuration ── */}
        <div className="panel setting wide">
          <span className="label">{t('settings.invoicing')}</span>
          {settings.isPending ? (
            <p className="muted">{t('common.loading')}</p>
          ) : (
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                void save('invoicing');
              }}
            >
              <label>
                {t('settings.invoicePrefix')}
                <input value={valueOf('invoicing', 'invoicePrefix')} onChange={(event) => set('invoicing', 'invoicePrefix', event.target.value)} maxLength={12} />
              </label>
              <label>
                {t('settings.invoiceNextNumber')}
                <input
                  type="number"
                  min={1}
                  value={valueOf('invoicing', 'invoiceNextNumber')}
                  onChange={(event) => set('invoicing', 'invoiceNextNumber', event.target.value)}
                />
              </label>
              <label>
                {t('settings.defaultCurrency')}
                <Select
                  block
                  value={valueOf('invoicing', 'defaultCurrency') || 'EUR'}
                  ariaLabel={t('settings.defaultCurrency')}
                  onChange={(next) => set('invoicing', 'defaultCurrency', next === 'USD' ? 'USD' : 'EUR')}
                  options={[
                    { value: 'EUR', label: 'EUR' },
                    { value: 'USD', label: 'USD' },
                  ]}
                />
              </label>
              <label>
                {t('settings.defaultDueDays')}
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={valueOf('invoicing', 'defaultInvoiceDueDays')}
                  onChange={(event) => set('invoicing', 'defaultInvoiceDueDays', event.target.value)}
                />
              </label>
              <label>
                {t('settings.defaultTaxRate')}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={String((Number(valueOf('invoicing', 'defaultTaxRateBasisPoints')) || 0) / 100)}
                  onChange={(event) => set('invoicing', 'defaultTaxRateBasisPoints', event.target.value)}
                />
              </label>
              <label>
                {t('settings.locale')}
                <Select
                  block
                  value={valueOf('invoicing', 'locale') || 'en'}
                  ariaLabel={t('settings.locale')}
                  onChange={(next) => set('invoicing', 'locale', next === 'sq' ? 'sq' : 'en')}
                  options={LOCALES.map((option) => ({ value: option.code, label: option.label }))}
                />
              </label>
              <label className="wide">
                {t('settings.driveFolder')}
                <input value={valueOf('invoicing', 'driveReceiptFolderId')} onChange={(event) => set('invoicing', 'driveReceiptFolderId', event.target.value)} maxLength={200} />
                <small className="muted">{t('settings.driveFolderHint')}</small>
              </label>
              <p className="muted wide">{t('settings.storedServer')}</p>
              <div className="row-actions wide">
                <button type="submit" className="primary" disabled={update.isPending}>
                  {update.isPending ? t('editor.saving') : t('settings.saveInvoicing')}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* ── reserves ── */}
        <div className="panel setting wide">
          <span className="label">{t('settings.reserves')}</span>
          {settings.isPending ? (
            <p className="muted">{t('common.loading')}</p>
          ) : (
            <form
              className="form-grid"
              onSubmit={(event) => {
                event.preventDefault();
                void save('reserves');
              }}
            >
              <label>
                {t('settings.accountantMonthly')}
                <input
                  inputMode="decimal"
                  value={String((Number(valueOf('reserves', 'accountantMonthlyCents')) || 0) / 100)}
                  onChange={(event) => set('reserves', 'accountantMonthlyCents', event.target.value)}
                />
              </label>
              <label>
                {t('settings.pensionReserve')}
                <input
                  inputMode="decimal"
                  value={valueOf('reserves', 'pensionReservePercent')}
                  onChange={(event) => set('reserves', 'pensionReservePercent', event.target.value)}
                />
              </label>
              <label>
                {t('settings.taxReserve')}
                <input
                  inputMode="decimal"
                  value={valueOf('reserves', 'taxReservePercent')}
                  onChange={(event) => set('reserves', 'taxReservePercent', event.target.value)}
                />
              </label>
              <p className="muted wide">{t('settings.storedServer')}</p>
              <div className="row-actions wide">
                <button type="submit" className="primary" disabled={update.isPending}>
                  {update.isPending ? t('editor.saving') : t('settings.saveReserves')}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* ── security ── */}
        <div className="panel setting">
          <span className="label">{t('settings.security')}</span>
          {DATA_SOURCE === 'mock' ? (
            <>
              <h2>{t('settings.modeMock')}</h2>
              <p>{t('settings.sessionMock')}</p>
            </>
          ) : (
            <>
              <h2>{session.data?.email ? t('settings.signedInAs', { email: session.data.email }) : '—'}</h2>
              <p>{session.data?.mode === 'dev' ? t('settings.sessionDev') : t('settings.sessionGoogle')}</p>
              {session.data?.mode === 'dev' && <p className="muted">{t('common.devMode')}</p>}
              {session.data?.authenticated && (
                <button
                  className="outline"
                  onClick={async () => {
                    await signOut();
                    invalidateSession();
                    notify(t('settings.signedOutToast'));
                  }}
                >
                  {t('settings.signOut')}
                </button>
              )}
            </>
          )}
        </div>

        {/* ── diagnostics ── */}
        <div className="panel setting">
          <span className="label">{t('settings.diagnostics')}</span>
          <h2>{health.data?.writesEnabled ? t('settings.writesEnabled') : t('settings.writesDisabled')}</h2>
          {health.data?.writeBlockReason && <p className="muted">{health.data.writeBlockReason}</p>}
          <p>
            {t('settings.dataSource')}: {DATA_SOURCE === 'mock' ? t('settings.modeMock') : t('settings.modeSheets')}
          </p>
          {health.data && (
            <>
              <p>
                {t('settings.authConfigured')}: {String(health.data.authConfigured)} · {t('settings.financeConfigured')}: {String(health.data.financeConfigured)}
              </p>
              <span className="label">{t('settings.appSheets')}</span>
              <ul className="sheet-list">
                {health.data.appSheets.map((sheet) => (
                  <li key={sheet.name}>{sheet.name}</li>
                ))}
              </ul>
            </>
          )}
          {health.data?.appsScript && !health.data.appsScript.reachable && (
            <>
              <span className="label">{t('settings.appsScriptUnreachable')}</span>
              <p className="form-error">{health.data.appsScript.error}</p>
            </>
          )}
          {health.data?.appsScript?.outdated && (
            <div className="notice warn">
              <strong>{t('settings.appsScriptOutdated')}</strong>
              <p>{t('settings.appsScriptOutdatedBody', { action: health.data.appsScript.missingAction ?? '?' })}</p>
            </div>
          )}
          {health.data?.configProblems && health.data.configProblems.length > 0 && (
            <>
              <span className="label">{t('settings.configProblems')}</span>
              <ul className="sheet-list">
                {health.data.configProblems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </>
          )}
          <p className="muted">{t('settings.lastRequestId')}: {lastRequestId}</p>
          <p className="muted">{t('settings.privacyNote')}</p>
        </div>
      </div>
    </section>
  );
}
