// Export rows (T-331, `sale.report_export`): queued by the API as the requester, claimed by the
// worker (SKIP LOCKED, a stuck `running` row is taken again after RUNNING_TIMEOUT), finished with
// the file and its audit row in one transaction, and expired once `expires_at` passes.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { ExportQuery, Report } from './export-sheet.ts';

/** How long a finished export can be downloaded. */
export const EXPORT_LIFETIME = '1 hour';
const RUNNING_TIMEOUT = '15 minutes';
const COLUMNS = `id, tenant_id, requested_by, report, query, status, error, row_count, truncated,
  object_key, attempts, version, created_at, expires_at`;

export interface ExportRow {
  id: string;
  tenant_id: string;
  requested_by: string;
  report: Report;
  query: ExportQuery;
  status: 'queued' | 'running' | 'done' | 'failed' | 'expired';
  error: 'EXPORT_FORBIDDEN' | 'EXPORT_FAILED' | null;
  row_count: number | null;
  truncated: boolean;
  object_key: string | null;
  attempts: number;
  version: string;
  created_at: Date;
  expires_at: Date | null;
}

export async function queueExport(
  db: Queryable,
  input: { tenantId: string; userId: string; report: Report; query: ExportQuery },
) {
  const { rows } = await db.query<ExportRow>(
    `INSERT INTO sale.report_export (tenant_id, requested_by, report, query)
     VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
    [input.tenantId, input.userId, input.report, JSON.stringify(input.query)],
  );
  return rows[0] as ExportRow;
}

/** The caller's own export; anyone else's is not found. */
export async function ownExport(
  db: Queryable,
  input: { tenantId: string; userId: string; id: string },
) {
  const { rows } = await db.query<ExportRow>(
    `SELECT ${COLUMNS} FROM sale.report_export
      WHERE id = $1 AND tenant_id = $2 AND requested_by = $3`,
    [input.id, input.tenantId, input.userId],
  );
  return rows[0];
}

export async function claimExport(db: Queryable, tenantId: string) {
  const { rows } = await db.query<ExportRow>(
    `UPDATE sale.report_export AS e SET status = 'running', attempts = e.attempts + 1,
       version = e.version + 1, updated_at = now()
      WHERE e.id = (SELECT id FROM sale.report_export
         WHERE tenant_id = $1 AND (status = 'queued'
           OR (status = 'running' AND updated_at < now() - $2::interval))
         ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${COLUMNS}`,
    [tenantId, RUNNING_TIMEOUT],
  );
  return rows[0];
}

export type ExportFinish =
  | { status: 'done'; rowCount: number; truncated: boolean; objectKey: string }
  | { status: 'failed'; error: 'EXPORT_FORBIDDEN' | 'EXPORT_FAILED' }
  | { status: 'queued' };

/** Ends (or re-queues) a claimed export; a finished one is audited with its filter and rows. */
export async function finishExport(tx: ClientBase, row: ExportRow, finish: ExportFinish) {
  const done = finish.status === 'done' ? finish : null;
  const { rowCount } = await tx.query(
    `UPDATE sale.report_export AS e SET status = $2, error = $3, row_count = $4, truncated = $5,
       object_key = $6, expires_at = CASE WHEN $2 = 'done' THEN now() + $7::interval END,
       version = e.version + 1, updated_at = now()
      WHERE e.id = $1 AND e.status = 'running' AND e.version = $8`,
    [
      row.id,
      finish.status,
      finish.status === 'failed' ? finish.error : null,
      done?.rowCount ?? null,
      done?.truncated ?? false,
      done?.objectKey ?? null,
      EXPORT_LIFETIME,
      row.version,
    ],
  );
  if (rowCount !== 1 || finish.status === 'queued') return;
  await auditExport(tx, row, finish);
}

function auditExport(
  tx: ClientBase,
  row: ExportRow,
  finish: Exclude<ExportFinish, { status: 'queued' }>,
) {
  const done = finish.status === 'done';
  const refused = finish.status === 'failed' && finish.error === 'EXPORT_FORBIDDEN';
  return writeAudit(tx, {
    tenant_id: row.tenant_id,
    actor_type: 'user',
    actor_id: row.requested_by,
    action: 'analytics.data.export',
    entity_type: 'analytics.export',
    entity_id: row.id,
    outcome: done ? 'success' : refused ? 'denied' : 'error',
    changes: {
      report: row.report,
      filter: row.query,
      ...(done
        ? { row_count: finish.rowCount, truncated: finish.truncated }
        : { error: finish.error }),
    },
    correlation_id: row.id,
  });
}

/** Finished exports past their lifetime (their files are removed by the caller). */
export async function expiredExports(db: Queryable, tenantId: string, limit: number) {
  const { rows } = await db.query<{ id: string; object_key: string }>(
    `SELECT id, object_key FROM sale.report_export
      WHERE tenant_id = $1 AND status = 'done' AND expires_at <= now()
      ORDER BY expires_at LIMIT $2`,
    [tenantId, limit],
  );
  return rows;
}

export async function markExpired(db: Queryable, id: string) {
  await db.query(
    `UPDATE sale.report_export AS e SET status = 'expired', version = e.version + 1,
       updated_at = now() WHERE e.id = $1 AND e.status = 'done'`,
    [id],
  );
}
