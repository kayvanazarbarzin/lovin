// The dashboard's key figures (T-330) as stat tiles: a label and a value; counts link to their
// drilldown. The won amount appears only when the API sent it (financial scope).
import { formatNumber, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
import { formatRate, type DashboardData } from './dashboard-model.ts';

/** Drilldown URL (`leads` or `deals`) with extra query keys, keeping the filters. */
export type DrillHref = (path: 'leads' | 'deals', extra?: Record<string, string>) => string;
type Kpis = DashboardData['kpis'];

interface Tile {
  key: string;
  label: MessageKey;
  value: string;
  href?: string;
}

function leadTiles(kpis: Kpis, locale: Locale, href: DrillHref): Tile[] {
  return [
    {
      key: 'leads',
      label: 'analytics.kpi.leads',
      value: formatNumber(kpis.leads, locale),
      href: href('leads'),
    },
    {
      key: 'converted',
      label: 'analytics.kpi.converted',
      value: formatNumber(kpis.converted, locale),
      href: href('leads', { status: 'converted' }),
    },
    {
      key: 'conversion',
      label: 'analytics.kpi.conversionRate',
      value: formatRate(kpis.conversion_rate, locale),
    },
  ];
}

function dealTiles(kpis: Kpis, locale: Locale, href: DrillHref): Tile[] {
  const deals = (key: 'open' | 'won' | 'lost', label: MessageKey, value: number): Tile => ({
    key,
    label,
    value: formatNumber(value, locale),
    href: href('deals', { outcome: key }),
  });
  const amount: Tile[] =
    kpis.won_amount === undefined
      ? []
      : [
          {
            key: 'amount',
            label: 'analytics.kpi.wonAmount',
            value: formatNumber(kpis.won_amount, locale),
          },
        ];
  return [
    deals('open', 'analytics.kpi.openDeals', kpis.open_deals),
    deals('won', 'analytics.kpi.wonDeals', kpis.won_deals),
    deals('lost', 'analytics.kpi.lostDeals', kpis.lost_deals),
    { key: 'winRate', label: 'analytics.kpi.winRate', value: formatRate(kpis.win_rate, locale) },
    ...amount,
  ];
}

export interface KpiTilesProps {
  kpis: Kpis;
  locale: Locale;
  t: Translate;
  href: DrillHref;
}

export function KpiTiles({ kpis, locale, t, href }: KpiTilesProps) {
  const overdue: Tile = {
    key: 'overdue',
    label: 'analytics.kpi.overdueTasks',
    value: formatNumber(kpis.overdue_tasks, locale),
  };
  const tiles = [...leadTiles(kpis, locale, href), ...dealTiles(kpis, locale, href), overdue];
  return (
    <section aria-label={t('analytics.kpis')}>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {tiles.map((tile) => (
          <div
            key={tile.key}
            data-testid={`kpi-${tile.key}`}
            className="flex flex-col gap-1 rounded-control border border-line bg-surface p-3"
          >
            <dt className="text-sm text-muted">{t(tile.label)}</dt>
            <dd className="text-2xl font-semibold text-ink">
              {tile.href ? (
                <a href={tile.href} className="hover:underline">
                  {tile.value}
                </a>
              ) : (
                tile.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
