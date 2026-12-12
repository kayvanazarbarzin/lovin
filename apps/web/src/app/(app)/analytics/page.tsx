// Sales and marketing dashboard (T-330, PRD MKT-012, SALE-009): `GET /reports/dashboard` for the
// period and filters in the URL (`from`/`to` = first and last day, channel, campaign, team). The API
// scopes every figure; a caller without `analytics.dashboard.view` sees the forbidden page.
import { formatDate } from '@lavin/i18n';
import { DashboardFilters } from '../../../features/analytics/DashboardFilters.tsx';
import { DashboardView } from '../../../features/analytics/DashboardView.tsx';
import { ExportButton } from '../../../features/analytics/ExportButton.tsx';
import { exportFilter } from '../../../features/analytics/export-model.ts';
import {
  apiQuery,
  lastDay,
  pageHref,
  readFilters,
  type DashboardData,
} from '../../../features/analytics/dashboard-model.ts';
import { pickModel } from '../../../features/marketing/attribution-model.ts';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../lib/locale.ts';
import { loadMe } from '../../../lib/me.ts';
import { allows } from '../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;
const TABLES = [
  'funnel',
  'sources',
  'campaigns',
  'velocity',
  'loss_reasons',
  'agents',
  'leads',
  'deals',
] as const;

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const filters = readFilters(params);
  const model = pickModel(params['attribution_model'], true);
  const session = await requireSession(pageHref('/analytics', filters));
  const [t, locale, me] = await Promise.all([getT(), getLocale(), loadMe()]);
  const query = apiQuery(filters, { attribution_model: model });
  const response = await apiFetch(session, `/reports/dashboard?${query}`);
  if (response.status === 403) return <Forbidden title="analytics.title" />;
  if (!response.ok) throw new Error(`dashboard: ${response.status}`);
  const data = (await response.json()) as DashboardData;
  const period = { from: data.filters.from, lastDay: lastDay(data.filters.to) };
  return (
    <main className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('analytics.title')}</h1>
        <p className="text-sm text-muted" data-testid="period">
          {t('analytics.period', {
            from: formatDate(new Date(period.from), { locale }),
            to: formatDate(new Date(period.lastDay), { locale }),
          })}
        </p>
      </div>
      <DashboardFilters filters={filters} period={period} options={data.options} />
      {allows(me?.permissions ?? {}, 'analytics.data.export') ? (
        <ExportButton reports={TABLES} filter={exportFilter(filters)} />
      ) : null}
      <DashboardView data={data} filters={filters} t={t} locale={locale} />
    </main>
  );
}
