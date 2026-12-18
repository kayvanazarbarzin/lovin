// Recording retention (T-218, ADR-005 §CTI 6), run by apps/worker. A recording past its
// `retain_until` (tenant setting cti.recording_retention_days, owner default 180) loses its stored
// copy; the row stays with `deleted_at` (cases and the audit trail reference it) and every removal
// is audited. Unused links stop working because they need a recording that is not deleted. The
// recording's transcript (T-522) goes with it: its versions and its analysis (T-523) are deleted,
// the row marked `deleted`. A voice bot's hand-off turns (T-559) are cleared at their own
// `retain_until`, set from the same setting when the bot handed the call off.
import { randomUUID } from 'node:crypto';
import type { ObjectStore } from '@lavin/files';
import type { Pool, PoolClient } from 'pg';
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

/** Deletes the recording's transcript text (every version); true when it had a transcript. */
async function removeTranscript(tx: PoolClient, recordingId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE call.transcript SET status = 'deleted', deleted_at = now(), error = NULL, ai = NULL,
       lease_until = NULL, updated_at = now()
     WHERE recording_id = $1 AND status <> 'deleted' RETURNING id`,
    [recordingId],
  );
  const id = rows[0]?.id;
  if (!id) return false;
  // The analysis (T-523) is read from the text: it goes with it.
  await tx.query('DELETE FROM call.analysis WHERE transcript_id = $1', [id]);
  await tx.query('DELETE FROM call.transcript_version WHERE transcript_id = $1', [id]);
  return true;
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
      const transcript = await removeTranscript(tx, row.id);
      await writeAudit(tx, {
        tenant_id: row.tenant_id,
        actor_type: 'system',
        actor_id: 'recording-retention',
        action: 'cti.recording.deleted',
        entity_type: 'cti.recording',
        entity_id: row.id,
        changes: {
          retain_until: row.retain_until.toISOString(),
          storage: row.storage,
          transcript_deleted: transcript,
        },
        outcome: 'success',
        correlation_id: randomUUID(),
      });
    }
    return rows.length === batch;
  });
}

/** Clears one batch of hand-off turns past their retention; true when more may be waiting. */
export async function purgeExpiredHandoffTurns(pool: Pool, batch = 100): Promise<boolean> {
  return transaction(pool, async (tx) => {
    const { rows } = await tx.query<{ id: string; tenant_id: string; call_id: string }>(
      `UPDATE call.handoff_request SET turns = '[]'
        WHERE id IN (SELECT id FROM call.handoff_request
                      WHERE retain_until <= now() AND turns <> '[]'::jsonb
                      ORDER BY retain_until LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, tenant_id, call_id`,
      [batch],
    );
    for (const row of rows)
      await writeAudit(tx, {
        tenant_id: row.tenant_id,
        actor_type: 'system',
        actor_id: 'recording-retention',
        action: 'cti.handoff.turns_deleted',
        entity_type: 'cti.call',
        entity_id: row.call_id,
        changes: { request_id: row.id },
        outcome: 'success',
        correlation_id: randomUUID(),
      });
    return rows.length === batch;
  });
}
