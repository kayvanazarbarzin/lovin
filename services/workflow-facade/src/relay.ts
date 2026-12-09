// Copies events the Flowable listener wrote to `lavin_outbox` (engine database, same transaction
// as the engine change) into Lavin's `evnt.outbox`, from where the standard relay publishes them.
// Two databases cannot share a transaction: rows are inserted with their original id
// (ON CONFLICT DO NOTHING) and only then marked relayed, so a crash in between causes a retry,
// never a duplicate or a loss.
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool } from 'pg';

interface EngineEvent {
  id: string;
  event_type: string;
  process_instance_id: string | null;
  process_definition_id: string | null;
  task_id: string | null;
  task_key: string | null;
  task_name: string | null;
  team_id: string | null;
  related_type: string | null;
  related_id: string | null;
  business_unit_id: string | null;
  assignee: string | null;
  occurred_at: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function envelope(tenantId: string, row: EngineEvent) {
  const aggregate = row.task_id && UUID.test(row.task_id) ? row.task_id : row.process_instance_id;
  return {
    ...createEvent({
      tenant_id: tenantId,
      event_type: row.event_type,
      schema_version: 1,
      aggregate_type: row.task_id ? 'bpm_task' : 'bpm_process',
      aggregate_id: aggregate && UUID.test(aggregate) ? aggregate : row.id,
      aggregate_version: 1,
      correlation_id: row.id,
      actor: { type: 'service', id: 'flowable' },
      payload: {
        process_instance_id: row.process_instance_id,
        process_definition_id: row.process_definition_id,
        task_id: row.task_id,
        task_key: row.task_key,
        task_name: row.task_name,
        team_id: row.team_id,
        related_type: row.related_type,
        related_id: row.related_id,
        business_unit_id: row.business_unit_id,
        assignee_id: row.assignee,
      },
    }),
    event_id: row.id,
    occurred_at: row.occurred_at.toISOString(),
  };
}

/** One batch; returns the number of events relayed. */
export async function relayEngineEvents(engine: Pool, lavin: Pool, tenantId: string, batch = 100) {
  const { rows } = await engine.query<EngineEvent>(
    `SELECT id::text, event_type, process_instance_id, process_definition_id, task_id, task_key, task_name, team_id, related_type, related_id,
            business_unit_id, assignee, occurred_at
       FROM lavin_outbox WHERE relayed_at IS NULL ORDER BY occurred_at LIMIT $1`,
    [batch],
  );
  for (const row of rows) {
    const tx = await lavin.connect();
    try {
      await tx.query('BEGIN');
      const exists = await tx.query('SELECT 1 FROM evnt.outbox WHERE id = $1', [row.id]);
      if (!exists.rowCount) await writeOutbox(tx, envelope(tenantId, row));
      await tx.query('COMMIT');
    } catch (error) {
      await tx.query('ROLLBACK');
      throw error;
    } finally {
      tx.release();
    }
    await engine.query('UPDATE lavin_outbox SET relayed_at = now() WHERE id = $1', [row.id]);
  }
  return rows.length;
}
