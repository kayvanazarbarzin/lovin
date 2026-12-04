// Recording retention (T-218, ADR-005 §CTI 6), run by apps/worker. A recording past its
// `retain_until` (tenant setting cti.recording_retention_days, owner default 180) loses its stored
// copy; the row stays with `deleted_at` (cases and the audit trail reference it) and every removal
// is audited. Unused links stop working because they need a recording that is not deleted.
import { randomUUID } from 'node:crypto';
import type { ObjectStore } from '@lavin/files';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';

export interface RetentionDeps {
  pool: Pool;
  store: ObjectStore;
}

interface Expired {
  id: string;
  tenant_id: string;
  storage: 'pbx' | 'object_store';
  locator: string;
  retain_until: Date;
}

/** Removes one batch of expired recordings; true when more may be waiting. */
export async function purgeExpiredRecordings(deps: RetentionDeps, batch = 50): Promise<boolean> {
  return transaction(deps.pool, async (tx) => {
    const { rows } = await tx.query<Expired>(
      `SELECT id, tenant_id, storage, locator, retain_until FROM call.recording
        WHERE deleted_at IS NULL AND retain_until <= now()
        ORDER BY retain_until LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batch],
    );
    for (const row of rows) {
      // The PBX keeps its own file under its own policy; only Lavin's copy is removed here.
      if (row.storage === 'object_store') await deps.store.remove(row.locator);
      await tx.query('UPDATE call.recording SET deleted_at = now() WHERE id = $1', [row.id]);
      await writeAudit(tx, {
        tenant_id: row.tenant_id,
        actor_type: 'system',
        actor_id: 'recording-retention',
        action: 'cti.recording.deleted',
        entity_type: 'cti.recording',
        entity_id: row.id,
        changes: { retain_until: row.retain_until.toISOString(), storage: row.storage },
        outcome: 'success',
        correlation_id: randomUUID(),
      });
    }
    return rows.length === batch;
  });
}
