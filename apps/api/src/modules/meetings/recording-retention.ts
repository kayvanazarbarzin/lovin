// Meeting recording retention and KEK rotation (T-543), run by apps/worker and the rotation CLI.
// A recording past its `retain_until` (meet.recording_retention_days when it was stored) loses its
// stored copy; the row stays with `deleted_at` and every removal is audited.
import { randomUUID } from 'node:crypto';
import { rewrapFileKey, type ObjectStore, type WrappingKey } from '@lavin/files';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';

interface Expired {
  id: string;
  tenant_id: string;
  meeting_id: string;
  locator: string;
  retain_until: Date;
}

/** Removes one batch of expired recordings; true when more may be waiting. */
export async function purgeExpiredMeetingRecordings(
  deps: { pool: Pool; store: ObjectStore },
  batch = 50,
): Promise<boolean> {
  return transaction(deps.pool, async (tx) => {
    const { rows } = await tx.query<Expired>(
      `SELECT id, tenant_id, meeting_id, locator, retain_until FROM meet.recording
        WHERE deleted_at IS NULL AND retain_until <= now()
        ORDER BY retain_until LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batch],
    );
    for (const row of rows) {
      await deps.store.remove(row.locator);
      await tx.query('UPDATE meet.recording SET deleted_at = now() WHERE id = $1', [row.id]);
      await writeAudit(tx, {
        tenant_id: row.tenant_id,
        actor_type: 'system',
        actor_id: 'meeting-recording-retention',
        action: 'meeting.recording.deleted',
        entity_type: 'meeting.recording',
        entity_id: row.id,
        changes: { meeting_id: row.meeting_id, retain_until: row.retain_until.toISOString() },
        outcome: 'success',
        correlation_id: randomUUID(),
      });
    }
    return rows.length === batch;
  });
}

/** KEK rotation: re-wraps every kept recording's file key in the caller's transaction. */
export async function rewrapMeetingRecordings(tx: PoolClient, from: WrappingKey, to: WrappingKey) {
  const { rows } = await tx.query<{ id: string; locator: string; wrapped_dek: Buffer; kek_id: string }>(
    `SELECT id, locator, wrapped_dek, kek_id FROM meet.recording
      WHERE deleted_at IS NULL AND kek_id <> $1 FOR UPDATE`,
    [to.id],
  );
  for (const row of rows) {
    const sealed = { wrappedKey: row.wrapped_dek, kekId: row.kek_id };
    const next = rewrapFileKey(from, to, sealed, row.locator);
    await tx.query('UPDATE meet.recording SET wrapped_dek = $2, kek_id = $3 WHERE id = $1', [
      row.id,
      next.wrappedKey,
      next.kekId,
    ]);
  }
  return rows.length;
}
