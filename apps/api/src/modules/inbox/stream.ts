// GET /inbox/stream (SSE, T-209): wakes on the outbox NOTIFY, reads new conversation events of the
// tenant (updates, SLA breaches) and sends each only if the caller may view that conversation now
// (ADR-003 §6). The payload is the current conversation plus what changed, never the raw event.
import type { Access } from '@lavin/authz';
import { OUTBOX_CHANNEL } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { openEventStream } from '../../sse.ts';
import { findConversation, toConversation, VIEW } from './conversations.ts';
import { CONVERSATION_UPDATED } from './routing.ts';
import { SLA_BREACHED } from './sla-breach.ts';

const TYPES = [CONVERSATION_UPDATED, SLA_BREACHED];

interface Pending {
  id: string;
  event_type: string;
  aggregate_id: string;
  occurred_at: Date;
  change: string | null;
  message_id: string | null;
}

async function pending(pool: Pool, tenantId: string, since: Date) {
  const { rows } = await pool.query<Pending>(
    `SELECT id, event_type, aggregate_id, occurred_at, payload->>'change' AS change,
            payload->>'message_id' AS message_id
       FROM evnt.outbox
      WHERE tenant_id = $1 AND event_type = ANY($2) AND occurred_at > $3
      ORDER BY occurred_at`,
    [tenantId, TYPES, since],
  );
  return rows;
}

export async function streamInbox(
  pool: Pool,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  access: Access,
) {
  const sent = new Set<string>();
  let since = new Date(Date.now() - 1_000);
  await openEventStream(pool, exchange, {
    channel: OUTBOX_CHANNEL,
    flush: async (send) => {
      for (const event of await pending(pool, access.tenantId, since)) {
        since = event.occurred_at > since ? event.occurred_at : since;
        if (sent.has(event.id)) continue;
        sent.add(event.id);
        const lookup = { access, permission: VIEW, id: event.aggregate_id };
        const conversation = await findConversation(pool, lookup);
        if (!conversation) continue;
        const change = event.event_type === SLA_BREACHED ? 'sla_breached' : event.change;
        const data = {
          change,
          message_id: event.message_id,
          conversation: toConversation(conversation),
        };
        send({ id: event.id, event: 'conversation', data });
      }
    },
  });
}
