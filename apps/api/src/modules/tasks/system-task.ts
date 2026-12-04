// Cards other modules open without a user (T-217: callback task for a missed call). The card goes
// to the first column of the board with that key and belongs to the board's owner team; the row,
// its audit entry and `task.created.v1` are written in the caller's transaction.
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export interface SystemTask {
  tenantId: string;
  boardKey: string;
  title: string;
  description?: string;
  related?: { type: string; id: string };
  /** Who opens it, e.g. `cti-follow-up`; also the audit actor. */
  actorId: string;
  correlationId: string;
}

interface Created {
  id: string;
  board_id: string;
  column_id: string;
  team_id: string | null;
}

async function insertCard(tx: ClientBase, input: SystemTask) {
  const { rows } = await tx.query<Created>(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, description, team_id,
                            related_type, related_id)
     SELECT b.tenant_id, b.id, c.id, 'standalone', $3, $4, b.owner_team, $5, $6
       FROM task.board b
       JOIN LATERAL (SELECT id FROM task.board_column WHERE board_id = b.id
                      ORDER BY position LIMIT 1) c ON true
      WHERE b.tenant_id = $1 AND b.key = $2
     RETURNING id, board_id, column_id, team_id`,
    [
      input.tenantId,
      input.boardKey,
      input.title,
      input.description ?? null,
      input.related?.type ?? null,
      input.related?.id ?? null,
    ],
  );
  return rows[0];
}

/** The new card's id, or null when the tenant has no board with that key (or it has no column). */
export async function openSystemTask(tx: ClientBase, input: SystemTask): Promise<string | null> {
  const created = await insertCard(tx, input);
  if (!created) return null;
  await writeAudit(tx, {
    tenant_id: input.tenantId,
    actor_type: 'system',
    actor_id: input.actorId,
    action: 'tasks.task.create',
    entity_type: 'task',
    entity_id: created.id,
    changes: { board_id: created.board_id, team_id: created.team_id },
    outcome: 'success',
    correlation_id: input.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: input.tenantId,
      event_type: 'task.created.v1',
      schema_version: 1,
      aggregate_type: 'task',
      aggregate_id: created.id,
      aggregate_version: 1,
      correlation_id: input.correlationId,
      actor: { type: 'system', id: input.actorId },
      payload: { board_id: created.board_id, column_id: created.column_id, title: input.title },
    }),
  );
  return created.id;
}
