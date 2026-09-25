const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2026-09' → 'September 2026' */
export const monthLabel = (month: string): string => {
  const [year, m] = month.split('-');
  return `${MONTH_NAMES[Number(m) - 1] ?? m} ${year}`;
};

/** ISO date → '24 Sept' (matches .tx-date styling of the prototype) */
export const shortDate = (iso: string): string => {
  const date = new Date(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** Header eyebrow: 'Friday, September 25, 2026' — always derived from the clock, never hardcoded. */
export const todayLine = (): string =>
  new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
