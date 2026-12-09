// Leads behind a dashboard figure (T-330): `GET /reports/dashboard/leads` with the dashboard
// filters plus status and owner; personal data only as the API grants it.
import { DrilldownFrame } from '../../../../features/analytics/DrilldownPage.tsx';
import { LeadTable } from '../../../../features/analytics/DrilldownTables.tsx';
import {
  apiQuery,
  pageHref,
  readFilters,
  type Drilldown,
  type LeadItem,
} from '../../../../features/analytics/dashboard-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function readExtra(params: SearchParams) {
  const extra: Record<string, string> = {};
  const { status, owner_id: owner } = params;
  if (typeof status === 'string' && /^[a-z_]{1,40}$/u.test(status)) extra['status'] = status;
  if (typeof owner === 'string' && UUID.test(owner)) extra['owner_id'] = owner;
  return extra;
}

export default async function LeadDrilldownPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const [filters, extra] = [readFilters(params), readExtra(params)];
  const session = await requireSession(pageHref('/analytics/leads', filters, extra));
  const response = await apiFetch(session, `/reports/dashboard/leads?${apiQuery(filters, extra)}`);
  if (response.status === 403) return <Forbidden title="analytics.leads.title" />;
  if (!response.ok) throw new Error(`dashboard leads: ${response.status}`);
  const data = (await response.json()) as Drilldown<LeadItem>;
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  return (
    <DrilldownFrame
      title="analytics.leads.title"
      back={pageHref('/analytics', filters)}
      truncated={data.truncated}
      count={data.items.length}
    >
      <LeadTable items={data.items} t={t} locale={locale} />
    </DrilldownFrame>
  );
}
