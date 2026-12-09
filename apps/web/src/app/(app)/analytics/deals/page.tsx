// Deals behind a dashboard figure (T-330): `GET /reports/dashboard/deals` with the period and team
// of the dashboard plus outcome and owner; amounts only in the caller's financial scope.
import { DrilldownFrame } from '../../../../features/analytics/DrilldownPage.tsx';
import { ExportButton } from '../../../../features/analytics/ExportButton.tsx';
import { exportFilter } from '../../../../features/analytics/export-model.ts';
import { DealTable } from '../../../../features/analytics/DrilldownTables.tsx';
import {
  apiQuery,
  pageHref,
  readFilters,
  type DealItem,
  type Drilldown,
} from '../../../../features/analytics/dashboard-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function readExtra(params: SearchParams) {
  const extra: Record<string, string> = {};
  const { outcome, owner_id: owner } = params;
  if (outcome === 'open' || outcome === 'won' || outcome === 'lost') extra['outcome'] = outcome;
  if (typeof owner === 'string' && UUID.test(owner)) extra['owner_id'] = owner;
  return extra;
}

export default async function DealDrilldownPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const [filters, extra] = [readFilters(params), readExtra(params)];
  const session = await requireSession(pageHref('/analytics/deals', filters, extra));
  const response = await apiFetch(session, `/reports/dashboard/deals?${apiQuery(filters, extra)}`);
  if (response.status === 403) return <Forbidden title="analytics.deals.title" />;
  if (!response.ok) throw new Error(`dashboard deals: ${response.status}`);
  const data = (await response.json()) as Drilldown<DealItem>;
  const [t, locale, me] = await Promise.all([getT(), getLocale(), loadMe()]);
  const canExport = allows(me?.permissions ?? {}, 'analytics.data.export');
  return (
    <DrilldownFrame
      title="analytics.deals.title"
      back={pageHref('/analytics', filters)}
      truncated={data.truncated}
      count={data.items.length}
      actions={
        canExport ? (
          <ExportButton reports={['deals']} filter={exportFilter(filters, extra)} />
        ) : null
      }
    >
      <DealTable items={data.items} t={t} locale={locale} />
    </DrilldownFrame>
  );
}
