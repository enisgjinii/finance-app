import { formatCents } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { monthLabel, monthYearShort } from '../../lib/format';
import { useI18n } from '../../i18n';

/** Hero totals are computed from the Sheet by the Apps Script aggregation. */
export function HeroSection({ data }: { data: DashboardPayload }) {
  const { t, locale } = useI18n();
  const eurTotal = data.totalBalance.EUR ?? 0;
  const usdTotal = data.totalBalance.USD;
  const fund = data.carFund;
  const progress = fund.targetCents > 0 ? Math.min(100, (fund.currentCents / fund.targetCents) * 100) : 0;
  const monthsLeft =
    fund.minimumMonthlyCents > 0 && fund.targetCents > fund.currentCents ? Math.ceil((fund.targetCents - fund.currentCents) / fund.minimumMonthlyCents) : 0;
  const projected = monthsLeft ? monthYearShort(new Date(new Date(`${data.asOf}T00:00:00`).getTime() + monthsLeft * 30.44 * 86400000), locale) : undefined;
  const asOfLabel = `${Number(data.asOf.slice(8, 10))} ${monthLabel(data.asOf, locale)}`;

  return (
    <>
      <section className="hero">
        <div>
          <span className="label">{t('hero.totalMoney')}</span>
          <div className="total">{formatCents(eurTotal, 'EUR')}</div>
          <p className="hero-asof">
            {t('hero.asOf', { date: asOfLabel })}
            {usdTotal ? ` · ${formatCents(usdTotal, 'USD')} USD` : ''}
          </p>
        </div>
        <div className="hero-side">
          <span>{t('hero.carFund')}</span>
          <strong>
            {formatCents(fund.currentCents, 'EUR')} <small>/ {formatCents(fund.targetCents, 'EUR')}</small>
          </strong>
          <div className="progress">
            <i style={{ width: `${progress.toFixed(1)}%` }} />
          </div>
          <span className="muted">{progress.toFixed(1)}%{projected ? ` · ${t('hero.projected', { date: projected })}` : ''}</span>
        </div>
      </section>
    </>
  );
}
