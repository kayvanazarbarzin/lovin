// GET /tasks/boards/{boardId}/stream (SSE). Wakes on the outbox NOTIFY, reads new task events of
// this board and sends each one only if the caller may see that task now (ADR-003 §6: every
// streamed event is scope-checked). The payload is the current task, never the raw event.
import type { Access } from '@lavin/authz';
import { OUTBOX_CHANNEL } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { toTask, visibleTask } from './repo.ts';

const TYPES = ['task.created.v1', 'task.transitioned.v1'];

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
  const listener = await pool.connect();
  const sent = new Set<string>();
  let since = new Date(Date.now() - 1_000);
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  reply.raw.write(': connected\n\n');
  const flush = async () => {
    for (const event of await pending(pool, access, boardId, since)) {
      since = event.occurred_at > since ? event.occurred_at : since;
      if (sent.has(event.id)) continue;
      sent.add(event.id);
      const task = await visibleTask(pool, access, event.aggregate_id);
      if (task)
        reply.raw.write(
          `id: ${event.id}\nevent: ${event.event_type}\ndata: ${JSON.stringify(toTask(task))}\n\n`,
        );
    }
  };
  listener.on('notification', () => void flush().catch(() => reply.raw.end()));
  await listener.query(`LISTEN ${OUTBOX_CHANNEL}`);
  const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
  request.raw.on('close', () => {
    clearInterval(heartbeat);
    void listener.query(`UNLISTEN ${OUTBOX_CHANNEL}`).finally(() => listener.release());
  });
}
