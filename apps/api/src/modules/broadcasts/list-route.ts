// GET /channels/broadcasts (T-614): the broadcasts the caller created or may approve, newest first,
// and for whoever may send, the accounts a new draft can use (names and providers only: the full
// account list needs `channels.account.view`, which most senders do not have).
import { hasPermission, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { cursorAt, decodeCursor, encodeCursor, type TimeCursor } from '../../time-cursor.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  APPROVE,
  BROADCAST_COLUMNS,
  BROADCAST_PROVIDERS,
  readScope,
  SEND,
  type BroadcastRow,
} from './store.ts';
import { broadcastView, toView } from './view.ts';

interface ListInput {
  status: BroadcastRow['status'] | null;
  cursor: TimeCursor | null;
  limit: number;
}

async function listBroadcasts(db: Queryable, access: Access, input: ListInput) {
  const scope = readScope(access, 6);
  const { rows } = await db.query<BroadcastRow & { cursor_at: string }>(
    `SELECT ${BROADCAST_COLUMNS}, ${cursorAt('b.created_at')}
       FROM chnl.broadcast b JOIN chnl.account a ON a.id = b.account_id
      WHERE b.tenant_id = $1 AND ($2::text IS NULL OR b.status = $2)
        AND ($3::timestamptz IS NULL OR (b.created_at, b.id) < ($3::timestamptz, $4::uuid))
        AND ${scope.text}
      ORDER BY b.created_at DESC, b.id DESC LIMIT $5`,
    [
      ...[access.tenantId, input.status, input.cursor?.at ?? null, input.cursor?.id ?? null],
      ...[input.limit + 1, ...scope.values],
    ],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > input.limit && last ? encodeCursor(last) : null };
}

const accountView = z.object({ id: z.uuid(), display_name: z.string(), provider: z.string() });

/** What `usableAccount` accepts for a new draft. */
async function sendingAccounts(db: Queryable, tenantId: string) {
  const { rows } = await db.query<z.infer<typeof accountView>>(
    `SELECT id, display_name, provider FROM chnl.account
      WHERE tenant_id = $1 AND status = 'active' AND provider = ANY($2) ORDER BY display_name, id`,
    [tenantId, BROADCAST_PROVIDERS],
  );
  return rows;
}

const query = z.object({
  status: z.enum(['draft', 'approved']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const response = {
  200: z.object({
    items: z.array(broadcastView),
    next_cursor: z.string().nullable(),
    /** Empty without `channels.message.send`. */
    accounts: z.array(accountView),
  }),
};

export function listRoute(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['channels'], querystring: query, response };
    const config = { permission: 'authenticated' } as const;
    app.get('/channels/broadcasts', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const maySend = hasPermission(access, SEND);
      if (!maySend && !hasPermission(access, APPROVE))
        return sendDenied(options.audit, request, reply, { status: 403, action: SEND });
      const cursor = decodeCursor(request.query.cursor);
      if (request.query.cursor && !cursor)
        return sendProblem(request, reply, { status: 400, code: 'VALIDATION_FAILED' });
      const { status = null, limit } = request.query;
      const [page, accounts] = await Promise.all([
        listBroadcasts(options.pool, access, { status, cursor, limit }),
        maySend ? sendingAccounts(options.pool, access.tenantId) : [],
      ]);
      reply.header('cache-control', 'no-store');
      return { items: page.rows.map(toView), next_cursor: page.next, accounts };
    });
  };
}
