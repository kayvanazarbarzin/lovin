// The caller's in-app notifications: list, mark read, and a live SSE stream. Every query is bound
// to the caller's own profile id, so nobody can read or mark another user's notifications.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { NOTIFICATION_CHANNEL } from './fanout.ts';
import { renderNotification } from './templates.ts';

interface Row {
  id: string;
  template: string;
  params: Record<string, string>;
  read_at: Date | null;
  created_at: Date;
}

export interface Owner {
  tenantId: string;
  userId: string;
}

function toNotification(row: Row) {
  return {
    id: row.id,
    template: row.template,
    params: row.params,
    ...renderNotification(row.template, row.params),
    read_at: row.read_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  };
}
export type Notification = ReturnType<typeof toNotification>;

const SELECT = `SELECT id, template, params, read_at, created_at FROM chnl.notification
  WHERE tenant_id = $1 AND user_id = $2 AND channel = 'in_app'`;

export async function listNotifications(
  pool: Pool,
  owner: Owner,
  query: { limit: number; unread: boolean },
): Promise<Notification[]> {
  const { rows } = await pool.query<Row>(
    `${SELECT} AND (NOT $3 OR read_at IS NULL) ORDER BY created_at DESC, id DESC LIMIT $4`,
    [owner.tenantId, owner.userId, query.unread, query.limit],
  );
  return rows.map(toNotification);
}

/** False when the id is not one of the caller's in-app notifications. */
export async function markRead(pool: Pool, owner: Owner, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE chnl.notification SET read_at = coalesce(read_at, now())
      WHERE id = $3 AND tenant_id = $1 AND user_id = $2 AND channel = 'in_app'`,
    [owner.tenantId, owner.userId, id],
  );
  return rowCount === 1;
}

/** SSE: wakes on the recipient's NOTIFY and sends each new in-app notification once. */
export async function streamNotifications(
  pool: Pool,
  request: FastifyRequest,
  reply: FastifyReply,
  owner: Owner,
) {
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
    const { rows } = await pool.query<Row>(`${SELECT} AND created_at >= $3 ORDER BY created_at`, [
      owner.tenantId,
      owner.userId,
      since,
    ]);
    for (const row of rows) {
      since = row.created_at > since ? row.created_at : since;
      if (sent.has(row.id)) continue;
      sent.add(row.id);
      const data = JSON.stringify(toNotification(row));
      reply.raw.write(`id: ${row.id}\nevent: notification\ndata: ${data}\n\n`);
    }
  };
  listener.on('notification', (message) => {
    if (message.payload === owner.userId) void flush().catch(() => reply.raw.end());
  });
  await listener.query(`LISTEN ${NOTIFICATION_CHANNEL}`);
  const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
  request.raw.on('close', () => {
    clearInterval(heartbeat);
    void listener.query(`UNLISTEN ${NOTIFICATION_CHANNEL}`).finally(() => listener.release());
  });
}
