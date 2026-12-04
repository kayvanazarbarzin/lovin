// First-response SLA breach (T-209, PRD §Inbox): run by apps/worker as a loop. Overdue open
// conversations (due passed, no reply yet) are marked `sla_breached_at` and get one
// `inbox.sla.breached.v1` in the same transaction; the mark is cleared only by a reply or a new SLA
// period, so a breach is announced once. SKIP LOCKED lets two workers share the scan.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { CONVERSATION_COLUMNS, type ConversationRow } from './routing.ts';

export const SLA_BREACHED = 'inbox.sla.breached.v1';

type BreachRow = ConversationRow & { tenant_id: string; sla_breached_at: Date };

/** Marks up to `limit` overdue conversations; returns how many were marked. */
export async function markSlaBreaches(pool: Pool, limit = 100): Promise<number> {
  return transaction(pool, async (tx) => {
    const { rows } = await tx.query<BreachRow>(
      `WITH due AS (
         SELECT id FROM chnl.conversation
          WHERE sla_due_at <= now() AND sla_breached_at IS NULL AND handled_by <> 'closed'
            AND merged_into_id IS NULL
          ORDER BY sla_due_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE chnl.conversation c SET sla_breached_at = now(), version = c.version + 1
         FROM due WHERE c.id = due.id
       RETURNING ${CONVERSATION_COLUMNS.split(', ')
         .map((column) => `c.${column}`)
         .join(', ')}, c.tenant_id, c.sla_breached_at`,
      [limit],
    );
    for (const row of rows) await writeOutbox(tx, breachEvent(row));
    return rows.length;
  });
}

function breachEvent(row: BreachRow) {
  return createEvent({
    tenant_id: row.tenant_id,
    event_type: SLA_BREACHED,
    schema_version: 1,
    aggregate_type: 'conversation',
    aggregate_id: row.id,
    aggregate_version: row.version,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'inbox-sla' },
    payload: {
      conversation_id: row.id,
      account_id: row.account_id,
      assignee_id: row.assignee_id,
      team_id: row.team_id,
      handled_by: row.handled_by,
      sla_due_at: row.sla_due_at?.toISOString() ?? null,
      breached_at: row.sla_breached_at.toISOString(),
    },
  });
}
