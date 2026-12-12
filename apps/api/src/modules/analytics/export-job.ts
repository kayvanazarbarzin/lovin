// The export job the worker runs (T-331, never inside an HTTP request): claims one queued export,
// loads the requester's access as it is now (profile bindings; token groups are not known here),
// re-checks `analytics.data.export` (a forecast, T-504: also its feature and `sales.quota.view`; a
// cohort, T-507: the same feature and `analytics.dashboard.view`),
// builds the sheet in the requester's scope and language, stores the CSV and finishes the row with
// its audit record. A failure re-queues the export up to MAX_ATTEMPTS, then fails it; the error is rethrown so the worker loop reports it. With nothing
// queued the job removes the files of expired exports.
import { hasPermission, loadAccess } from '@lavin/authz';
import type { ObjectStore } from '@lavin/files';
import { translator } from '@lavin/i18n';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { userLocale } from '../orgs/index.ts';
import { forecastExportRefusal } from '../sales/index.ts';
import { cohortExportRefusal } from './cohort-sheet.ts';
import { csvText } from './export-csv.ts';
import { buildSheet } from './export-tables.ts';
import {
  claimExport,
  expiredExports,
  finishExport,
  markExpired,
  type ExportFinish,
  type ExportRow,
} from './exports.ts';
import { resolveFilters } from './filters.ts';
import { EXPORT } from './options.ts';

export interface ExportJobDeps {
  pool: Pool;
  tenantId: string;
  store: Pick<ObjectStore, 'put' | 'remove'>;
}

const MAX_ATTEMPTS = 3;
const EXPIRE_BATCH = 50;

async function requesterAccess(pool: Pool, row: ExportRow) {
  const { rows } = await pool.query<{ keycloak_sub: string }>(
    'SELECT keycloak_sub FROM orgs.user_profile WHERE id = $1 AND tenant_id = $2',
    [row.requested_by, row.tenant_id],
  );
  const subject = rows[0]?.keycloak_sub;
  if (!subject) return null;
  const principal = { kind: 'user' as const, subject, tenantId: row.tenant_id, groups: [] };
  const access = await loadAccess(pool, principal);
  return access.userId === row.requested_by ? access : null;
}

async function produce(deps: ExportJobDeps, row: ExportRow): Promise<ExportFinish> {
  const access = await requesterAccess(deps.pool, row);
  const forbidden =
    !access ||
    !hasPermission(access, EXPORT) ||
    (row.report === 'forecast' && (await forecastExportRefusal(deps.pool, access)) !== null) ||
    (row.report === 'cohort' && (await cohortExportRefusal(deps.pool, access)) !== null);
  if (forbidden) return { status: 'failed', error: 'EXPORT_FORBIDDEN' };
  const { query } = row;
  const filters = await resolveFilters(deps.pool, row.tenant_id, {
    from: new Date(query.from),
    to: new Date(query.to),
    channel: query.channel ?? undefined,
    campaign_id: query.campaign_id ?? undefined,
    team_id: query.team_id ?? undefined,
  });
  const t = translator(await userLocale(deps.pool, access));
  const sheet = await buildSheet(row.report, { pool: deps.pool, access, filters, query, t });
  const objectKey = `${row.tenant_id}/exports/${row.id}.csv`;
  const body = Buffer.from(csvText(sheet.header, sheet.rows), 'utf8');
  await deps.store.put(objectKey, body, 'text/csv; charset=utf-8');
  return { status: 'done', rowCount: sheet.rows.length, truncated: sheet.truncated, objectKey };
}

/** Removes the files of exports past their lifetime and marks them expired. */
export async function expireReportExports(deps: ExportJobDeps) {
  for (const item of await expiredExports(deps.pool, deps.tenantId, EXPIRE_BATCH)) {
    await deps.store.remove(item.object_key);
    await markExpired(deps.pool, item.id);
  }
}

/** One export; resolves true when one was processed (more may be waiting). */
export async function exportPendingReports(deps: ExportJobDeps): Promise<boolean> {
  const row = await claimExport(deps.pool, deps.tenantId);
  if (!row) {
    await expireReportExports(deps);
    return false;
  }
  let finish: ExportFinish;
  try {
    finish = await produce(deps, row);
  } catch (error) {
    const retry = row.attempts < MAX_ATTEMPTS;
    const failed: ExportFinish = retry
      ? { status: 'queued' }
      : { status: 'failed', error: 'EXPORT_FAILED' };
    await transaction(deps.pool, (tx) => finishExport(tx, row, failed));
    throw error;
  }
  await transaction(deps.pool, (tx) => finishExport(tx, row, finish));
  return true;
}
