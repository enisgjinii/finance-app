/**
 * User-tunable estimates. These are SETTINGS (persisted locally), not data:
 * real money figures always come from the Sheets API / finance-engine.
 */
export type EstimateSettings = {
  taxRatePercent: number;
  pensionRatePercent: number;
  accountantMonthlyCents: number;
  invoiceCurrency: 'EUR' | 'USD';
};

const STORAGE_KEY = 'finance-settings';

export const DEFAULT_SETTINGS: EstimateSettings = {
  taxRatePercent: 10,
  pensionRatePercent: 6,
  accountantMonthlyCents: 5000,
  invoiceCurrency: 'EUR',
};

export const readSettings = (): EstimateSettings => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<EstimateSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
};

export const writeSettings = (patch: Partial<EstimateSettings>): EstimateSettings => {
  const next = { ...readSettings(), ...patch };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
};
