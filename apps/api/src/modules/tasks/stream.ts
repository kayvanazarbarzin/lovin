// GET /tasks/boards/{boardId}/stream (SSE). Wakes on the outbox NOTIFY, reads new task events of
// this board and sends each one only if the caller may see that task now (ADR-003 §6: every
// streamed event is scope-checked). The payload is the current task, never the raw event.
import type { Access } from '@lavin/authz';
import { OUTBOX_CHANNEL } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { openEventStream } from '../../sse.ts';
import { userLocale } from '../orgs/index.ts';
import { taskIn, toTask, visibleTask } from './repo.ts';

// task.ended.v1 (T-562) sends the card with `ended_at`: the board drops it.
const TYPES = ['task.created.v1', 'task.transitioned.v1', 'task.ended.v1'];

async function pending(pool: Pool, access: Access, boardId: string, since: Date) {
  const { rows } = await pool.query<{
    id: string;
    event_type: string;
    aggregate_id: string;
    occurred_at: Date;
  }>(
    `SELECT id, event_type, aggregate_id, occurred_at FROM evnt.outbox
      WHERE tenant_id = $1 AND event_type = ANY($2) AND payload->>'board_id' = $3 AND occurred_at > $4
      ORDER BY occurred_at`,
    [access.tenantId, TYPES, boardId, since],
  );
  return rows;
}

export async function streamBoard(
  pool: Pool,
  request: FastifyRequest,
  reply: FastifyReply,
  input: { access: Access; boardId: string },
) {
  const { access, boardId } = input;
  const locale = await userLocale(pool, access);
  const sent = new Set<string>();
  let since = new Date(Date.now() - 1_000);
  await openEventStream(
    pool,
    { request, reply },
    {
      channel: OUTBOX_CHANNEL,
      flush: async (send) => {
        for (const event of await pending(pool, access, boardId, since)) {
          since = event.occurred_at > since ? event.occurred_at : since;
          if (sent.has(event.id)) continue;
          sent.add(event.id);
          const task = await visibleTask(pool, access, event.aggregate_id);
          if (task)
            send({ id: event.id, event: event.event_type, data: taskIn(toTask(task), locale) });
        }
      },
    },
  );
}
