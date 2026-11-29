// Deferred antivirus scan (T-117), run by apps/worker. Picks attachments still `pending` (scanner was
// down at upload) and, for tenants whose antivirus is on, those uploaded while it was off
// (`not_scanned`). Infected bytes are retained under a private quarantine key. Removing the
// original key revokes previously issued download links.
import { randomUUID } from 'node:crypto';
import type { ClamdConfig, ObjectStore } from '@lavin/files';
import { scanBuffer } from '@lavin/files';
import { readFilePolicy } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';

export interface ScanDeps {
  pool: Pool;
  store: ObjectStore;
  clamd: ClamdConfig;
}
interface Candidate {
  id: string;
  tenant_id: string;
  task_id: string;
  object_key: string;
}

async function candidates(pool: Pool, batch: number): Promise<Candidate[]> {
  const tenants = await pool.query<{ tenant_id: string }>(
    `SELECT DISTINCT tenant_id FROM task.attachment WHERE scan_status IN ('pending', 'not_scanned')`,
  );
  const found: Candidate[] = [];
  for (const { tenant_id: tenantId } of tenants.rows) {
    const policy = await readFilePolicy(pool, tenantId);
    const statuses = policy.antivirus === 'clamav' ? ['pending', 'not_scanned'] : ['pending'];
    const { rows } = await pool.query<Candidate>(
      `SELECT id, tenant_id, task_id, object_key FROM task.attachment
        WHERE tenant_id = $1 AND scan_status = ANY($2) ORDER BY created_at LIMIT $3`,
      [tenantId, statuses, batch - found.length],
    );
    found.push(...rows);
    if (found.length >= batch) break;
  }
  return found;
}

async function markInfected(tx: PoolClient, row: Candidate, signature: string) {
  await tx.query(
    `UPDATE task.attachment SET scan_status = 'infected', scan_detail = $2, scanned_at = now(), object_key = $3
      WHERE id = $1`,
    [row.id, signature, quarantineKey(row)],
  );
  await writeAudit(tx, {
    tenant_id: row.tenant_id,
    actor_type: 'system',
    actor_id: 'attachment-scan',
    action: 'tasks.attachment.infected',
    entity_type: 'task',
    entity_id: row.task_id,
    changes: { attachment_id: row.id, signature },
    outcome: 'denied',
    correlation_id: randomUUID(),
  });
}

function quarantineKey(row: Candidate) {
  return `${row.tenant_id}/quarantine/${row.id}`;
}

async function inspect(deps: ScanDeps, row: Candidate) {
  // A previous attempt may have moved the bytes before the database transaction rolled back.
  let bytes: Buffer;
  try {
    bytes = await deps.store.get(row.object_key);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'NoSuchKey') throw error;
    await deps.store.get(quarantineKey(row));
    return { status: 'infected' as const, signature: 'previously_quarantined' };
  }
  const result = await scanBuffer(deps.clamd, bytes);
  if (result.status === 'infected') {
    await deps.store.put(quarantineKey(row), bytes, 'application/octet-stream');
    await deps.store.remove(row.object_key);
  }
  return result;
}

/** Scans one attachment; false when the scanner is unavailable (nothing changed). */
async function scanOne(deps: ScanDeps, row: Candidate) {
  return transaction(deps.pool, async (tx) => {
    const locked = await tx.query(
      `SELECT 1 FROM task.attachment WHERE id = $1 AND scan_status IN ('pending', 'not_scanned')
        FOR UPDATE SKIP LOCKED`,
      [row.id],
    );
    if (!locked.rowCount) return true;
    const result = await inspect(deps, row);
    if (result.status === 'unavailable') return false;
    if (result.status === 'infected') await markInfected(tx, row, result.signature);
    else
      await tx.query(
        `UPDATE task.attachment SET scan_status = 'clean', scan_detail = NULL, scanned_at = now()
          WHERE id = $1`,
        [row.id],
      );
    return true;
  });
}

/** One batch; resolves true when a full batch was scanned (more may be waiting). */
export async function scanPendingAttachments(deps: ScanDeps, batch = 20): Promise<boolean> {
  const rows = await candidates(deps.pool, batch);
  for (const row of rows) if (!(await scanOne(deps, row))) return false;
  return rows.length === batch;
}
