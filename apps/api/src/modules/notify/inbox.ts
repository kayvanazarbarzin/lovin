// The caller's in-app notifications: list, mark read, and a live SSE stream. Every query is bound
// to the caller's own profile id, so nobody can read or mark another user's notifications.
import type { Access } from '@lavin/authz';
import type { Locale } from '@lavin/i18n';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { userLocale } from '../orgs/index.ts';
import { openEventStream } from '../../sse.ts';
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

function toNotification(row: Row, locale: Locale) {
  return {
    id: row.id,
    template: row.template,
    params: row.params,
    ...renderNotification(row.template, row.params, locale),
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
  locale: Locale,
): Promise<Notification[]> {
  const { rows } = await pool.query<Row>(
    `${SELECT} AND (NOT $3 OR read_at IS NULL) ORDER BY created_at DESC, id DESC LIMIT $4`,
    [owner.tenantId, owner.userId, query.unread, query.limit],
  );
  return rows.map((row) => toNotification(row, locale));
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
  const sent = new Set<string>();
  const locale = await userLocale(pool, request.access as Access);
  let since = new Date(Date.now() - 1_000);
  await openEventStream(
    pool,
    { request, reply },
    {
      channel: NOTIFICATION_CHANNEL,
      wakes: (payload) => payload === owner.userId,
      flush: async (send) => {
        const { rows } = await pool.query<Row>(
          `${SELECT} AND created_at >= $3 ORDER BY created_at`,
          [owner.tenantId, owner.userId, since],
        );
        for (const row of rows) {
          since = row.created_at > since ? row.created_at : since;
          if (sent.has(row.id)) continue;
          sent.add(row.id);
          send({ id: row.id, event: 'notification', data: toNotification(row, locale) });
        }
      },
    },
  );
}
