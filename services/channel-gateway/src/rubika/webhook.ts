// Rubika webhook (ADR-005 §Channel 3): (1) active webhook-mode account by the random path alias,
// (2) the caller's address against the account's optional allowlist — both before the body is parsed,
// (3) schema, (4) replay window, (5) idempotent store, fast 200. Unknown alias → 404, address not
// allowed → 401. Updates outside the window or of other types are acknowledged and dropped, so Rubika
// does not retry them.
import type { FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { storeInbound } from '../inbound.ts';
import { fromRubikaUpdate, insideReplayWindow, parseWebhookBody } from './inbound.ts';

interface RubikaRequest {
  alias: string;
  /** Socket address of the caller (`::ffff:` IPv4 form allowed). */
  ip: string;
  body: string;
}

async function findAccount(pool: Pool, alias: string, ip: string) {
  const { rows } = await pool.query<{ id: string; tenant_id: string; allowed: boolean }>(
    `SELECT id, tenant_id,
            (inbound_allowlist IS NULL OR $2::inet <<= ANY (inbound_allowlist)) AS allowed
       FROM chnl.account
      WHERE provider = 'rubika' AND alias = $1 AND status = 'active' AND mode = 'webhook'`,
    [alias, ip.replace(/^::ffff:/, '')],
  );
  return rows[0];
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export async function rubikaWebhook(pool: Pool, request: RubikaRequest, reply: FastifyReply) {
  const row = await findAccount(pool, request.alias, request.ip);
  if (!row) return reply.code(404).send();
  if (!row.allowed) return reply.code(401).send();
  const update = parseWebhookBody(parse(request.body));
  if (!update) return reply.code(400).send();
  const message = fromRubikaUpdate(update);
  if (!message || !insideReplayWindow(message))
    return reply.code(200).send({ ok: true, ignored: true });
  const account = { id: row.id, tenantId: row.tenant_id, provider: 'rubika' as const };
  const result = await storeInbound(pool, account, message);
  return reply.code(200).send({ ok: true, duplicate: !result.stored });
}
