// GET /cti/stream (SSE, T-215, ADR-005 §CTI 5): screen pop. Wakes on the outbox NOTIFY and sends a
// `call.ringing.v1` only to the user mapped to that extension (`call.agent_extension`); everyone
// else gets nothing. The pop carries the call, the best phone match and the contact card with the
// caller's field policy applied — never the raw event — and what a voice bot handed over (T-559).
import type { Access } from '@lavin/authz';
import { OUTBOX_CHANNEL } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { openEventStream } from '../../sse.ts';
import { findContactCard } from '../crm/index.ts';
import { callHandoff } from './handoff.ts';

interface Ringing {
  id: string;
  occurred_at: Date;
  call_id: string;
  extension: string;
}

interface PopCall {
  id: string;
  direction: string;
  caller_number: string | null;
  started_at: Date;
  contact_ref: string | null;
  confidence: string | null;
}

/** Ringing events since `since` for extensions mapped to this user. */
async function ringingForUser(pool: Pool, access: Access, since: Date) {
  const { rows } = await pool.query<Ringing>(
    `SELECT o.id, o.occurred_at, o.payload->>'call_id' AS call_id, a.extension
       FROM evnt.outbox o
       JOIN call.agent_extension a ON a.tenant_id = o.tenant_id
        AND a.connection_id::text = o.payload->>'connection_id' AND a.extension = o.payload->>'extension'
      WHERE o.tenant_id = $1 AND o.event_type = 'call.ringing.v1' AND o.occurred_at > $2
        AND a.user_id = $3
      ORDER BY o.occurred_at`,
    [access.tenantId, since, access.userId],
  );
  return rows;
}

async function popOf(pool: Pool, access: Access, ringing: Ringing) {
  const { rows } = await pool.query<PopCall>(
    `SELECT c.id, c.direction, c.caller_number, c.started_at,
            i.crm_contact_id AS contact_ref, i.confidence::text
       FROM call.call c
       LEFT JOIN LATERAL (SELECT crm_contact_id, confidence FROM cust.identity
                           WHERE tenant_id = c.tenant_id AND identity_type = 'phone'
                             AND identity_value = c.caller_number AND unlinked_at IS NULL
                           ORDER BY confidence DESC LIMIT 1) i ON true
      WHERE c.tenant_id = $1 AND c.id = $2`,
    [access.tenantId, ringing.call_id],
  );
  const call = rows[0];
  if (!call) return null;
  const contact = call.contact_ref ? await findContactCard(pool, access, call.contact_ref) : null;
  const bot = await callHandoff(pool, call.id);
  return {
    call: {
      id: call.id,
      direction: call.direction,
      caller_number: call.caller_number,
      extension: ringing.extension,
      started_at: call.started_at.toISOString(),
    },
    ...(call.contact_ref
      ? { match: { contact_id: call.contact_ref, confidence: Number(call.confidence) } }
      : {}),
    ...(contact ? { contact } : {}),
    ...(bot ? { bot } : {}),
  };
}

export async function streamScreenPops(
  pool: Pool,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  access: Access,
) {
  const sent = new Set<string>();
  let since = new Date(Date.now() - 1_000);
  await openEventStream(pool, exchange, {
    channel: OUTBOX_CHANNEL,
    flush: async (send) => {
      if (!access.userId) return; // a service client answers no extension
      for (const ringing of await ringingForUser(pool, access, since)) {
        since = ringing.occurred_at > since ? ringing.occurred_at : since;
        if (sent.has(ringing.id)) continue;
        sent.add(ringing.id);
        const pop = await popOf(pool, access, ringing);
        if (pop) send({ id: ringing.id, event: 'screen_pop', data: pop });
      }
    },
  });
}
