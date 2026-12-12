// Lead cohorts as a CSV sheet of the report export job (T-507): the rows the cohort report shows
// the requester (same scope, filters and money rule), one column per month offset for converted
// leads and, where the requester may see amounts, one per offset for revenue. A cohort export
// needs `feature.sales.forecast` (else 404) and `analytics.dashboard.view` (else 403).
import { hasPermission, type Access } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { LAST_OFFSET } from './cohort.ts';
import { cohortReport } from './cohort-report.ts';
import { COHORT_FEATURE } from './cohort-routes.ts';
import type { Sheet, SheetContext } from './export-sheet.ts';
import { DASHBOARD } from './options.ts';

/** Why the caller may not export cohorts, or null when they may. */
export async function cohortExportRefusal(pool: Pool, access: Access) {
  if (!(await isFeatureEnabled(pool, access.tenantId, COHORT_FEATURE))) return 'disabled' as const;
  return hasPermission(access, DASHBOARD) ? null : ('forbidden' as const);
}

export async function cohortSheet(context: SheetContext): Promise<Sheet> {
  const { t, query } = context;
  const report = await cohortReport(context.pool, context.access, {
    from: new Date(query.from),
    to: new Date(query.to),
    teamId: query.team_id,
    territoryId: query.territory_id ?? null,
    timeZone: context.filters.timeZone,
  });
  const money = report.rows.some((row) => row.revenue !== undefined);
  const offsets = Array.from({ length: LAST_OFFSET + 1 }, (_, offset) =>
    offset === LAST_OFFSET ? `${offset}+` : String(offset),
  );
  const header = [
    t('cohort.col.month'),
    t('cohort.col.leads'),
    t('cohort.col.converted'),
    t('cohort.col.rate'),
    ...(money ? [t('cohort.col.revenue')] : []),
    ...offsets.map((n) => t('cohort.col.offset', { n })),
    ...(money ? offsets.map((n) => t('cohort.col.offsetRevenue', { n })) : []),
  ];
  const rows = report.rows.map((row) => [
    row.month,
    String(row.leads),
    String(row.converted),
    row.conversion_rate === null ? '' : String(row.conversion_rate),
    ...(money ? [String(row.revenue ?? 0)] : []),
    ...row.cells.map((cell) => String(cell.converted)),
    ...(money ? row.cells.map((cell) => String(cell.revenue ?? 0)) : []),
  ]);
  return { header, rows, truncated: false };
}
