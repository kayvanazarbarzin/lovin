// Server-side reads of the forecast page (T-504). The API answers 404 while the tenant's
// `feature.sales.forecast` flag is off; the page then says so. With an owner chosen the page also
// reads that owner's deals and weekly trend.
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import { readJson } from '../crm/load.ts';
import type {
  ForecastDeal,
  ForecastReport,
  ForecastSelection,
  TrendPoint,
} from './forecast-model.ts';

export interface ForecastPageData {
  report: ForecastReport;
  deals: ForecastDeal[] | null;
  trend: TrendPoint[] | null;
}

export async function loadForecast(
  session: Session,
  selection: ForecastSelection,
): Promise<ForecastPageData | 'disabled' | null> {
  const period = `kind=${selection.kind}&year=${selection.year}&number=${selection.number}`;
  const response = await apiFetch(session, `/sales/forecast?${period}&by=${selection.by}`);
  if (response.status === 404) return 'disabled';
  if (!response.ok) return null;
  const report = (await response.json()) as ForecastReport;
  if (!selection.owner) return { report, deals: null, trend: null };
  const owner = `owner_type=${selection.by}&owner_id=${selection.owner}`;
  const [deals, trend] = await Promise.all([
    readJson<{ items: ForecastDeal[] }>(session, `/sales/forecast/deals?${period}&${owner}`),
    readJson<{ items: TrendPoint[] }>(session, `/sales/forecast/trend?${owner}`),
  ]);
  return { report, deals: deals?.items ?? [], trend: trend?.items ?? [] };
}
