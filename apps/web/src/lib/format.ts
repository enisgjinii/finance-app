import type { Locale } from '../i18n';

/**
 * Albanian month/weekday names are hardcoded on purpose: several browsers
 * ship without `sq` ICU data, and Intl then silently falls back to en-US.
 * English keeps using Intl ('en-GB'), which is universally available.
 */
const MONTHS_SQ = ['Janar', 'Shkurt', 'Mars', 'Prill', 'Maj', 'Qershor', 'Korrik', 'Gusht', 'Shtator', 'Tetor', 'Nëntor', 'Dhjetor'];
const MONTHS_SQ_SHORT = ['Jan', 'Shk', 'Mar', 'Pri', 'Maj', 'Qer', 'Kor', 'Gsh', 'Sht', 'Tet', 'Nën', 'Dhj'];
const WEEKDAYS_SQ = ['E Diel', 'E Hënë', 'E Martë', 'E Mërkurë', 'E Enjte', 'E Premte', 'E Shtunë'];

const parse = (isoLike: string): Date | null => {
  const date = new Date(`${isoLike.length === 7 ? `${isoLike}-01` : isoLike}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** '2026-09' → 'September 2026' / 'Shtator 2026' depending on locale. */
export const monthLabel = (month: string, locale: Locale): string => {
  const date = parse(month);
  if (!date) return month;
  if (locale === 'sq') return `${MONTHS_SQ[date.getMonth()]} ${date.getFullYear()}`;
  return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
};

/** '2026-09-24' → '24 Sep' / '24 Sht'. */
export const shortDate = (iso: string, locale: Locale): string => {
  const date = parse(iso);
  if (!date) return iso;
  if (locale === 'sq') return `${pad(date.getDate())} ${MONTHS_SQ_SHORT[date.getMonth()]}`;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

/** Projected/goal dates like 'Mar 2029' / 'Mar 2029' (short month + year). */
export const monthYearShort = (date: Date, locale: Locale): string =>
  locale === 'sq' ? `${MONTHS_SQ_SHORT[date.getMonth()]} ${date.getFullYear()}` : date.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** Header eyebrow: 'Friday, September 25, 2026' / 'E Premte, 25 Shtator 2026'. */
export const todayLine = (locale: Locale): string => {
  const now = new Date();
  if (locale === 'sq') return `${WEEKDAYS_SQ[now.getDay()]}, ${now.getDate()} ${MONTHS_SQ[now.getMonth()]} ${now.getFullYear()}`;
  return now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};
