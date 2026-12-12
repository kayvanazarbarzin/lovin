// The forecast as a CSV sheet of the report export job (T-504): the rows the report shows the
// requester, built in the worker with the requester's access. An export needs the forecast
// feature and `sales.quota.view` as well as the export permission.
import { hasPermission, type Access } from '@lavin/authz';
import type { Translate } from '@lavin/i18n';
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { forecastReport } from './forecast-report.ts';
import type { ForecastQuery } from './forecast-schema.ts';
import { FEATURE, VIEW } from './quota-store.ts';

const HIDDEN = '***';

/** Why the caller may not export the forecast, or null when they may. */
export async function forecastExportRefusal(pool: Pool, access: Access) {
  if (!(await isFeatureEnabled(pool, access.tenantId, FEATURE))) return 'disabled' as const;
  return hasPermission(access, VIEW) ? null : ('forbidden' as const);
}

export async function forecastSheet(input: {
  pool: Pool;
  access: Access;
  query: ForecastQuery;
  t: Translate;
}) {
  const { t } = input;
  const { items } = await forecastReport(input.pool, input.access, input.query);
  const amount = (value: number | null) => (value === null ? HIDDEN : String(value));
  const header = [
    t('forecast.col.owner'),
    t('forecast.col.target'),
    t('forecast.col.closedWon'),
    t('forecast.col.attainment'),
    t('forecast.col.weighted'),
    t('forecast.col.commit'),
    t('forecast.col.bestCase'),
    t('forecast.col.pipeline'),
    t('forecast.col.deals'),
  ];
  const rows = items.map((row) => [
    row.owner_name ?? row.owner_id,
    row.quota ? `${row.quota.target_amount} ${row.quota.currency}` : '',
    amount(row.closed_won),
    row.attainment === null ? '' : String(row.attainment),
    amount(row.weighted),
    amount(row.commit),
    amount(row.best_case),
    amount(row.pipeline),
    String(row.deals),
  ]);
  return { header, rows, truncated: false };
}
