// Public webhook ingress (ADR-005 §Channel 3). Order matters: (1) account by random path alias and
// provider, (2) secret header checked in constant time BEFORE the body is parsed (AGENTS §8),
// (3) schema validation, (4) idempotent store, (5) fast 200. Unknown alias → 404, bad secret → 401;
// neither response says which part was wrong.
import { timingSafeEqual } from 'node:crypto';
import { readSecret, type Kek } from '@lavin/settings';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { registerUnsubscribe } from './email/unsubscribe-routes.ts';
import { receiveUpdate, updateSchema, type ChannelAccount } from './inbound.ts';

export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

interface AccountRow {
  id: string;
  tenant_id: string;
  secret_name: string;
}

async function findAccount(pool: Pool, provider: string, alias: string) {
  const { rows } = await pool.query<AccountRow>(
    `SELECT a.id, a.tenant_id, s.name AS secret_name FROM chnl.account a
       JOIN conf.secret_ref s ON s.id = a.webhook_secret_ref AND s.revoked_at IS NULL
      WHERE a.provider = $1 AND a.alias = $2 AND a.status = 'active'`,
    [provider, alias],
  );
  return rows[0];
}

function sameSecret(expected: string, given: string | string[] | undefined): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function webhookServer(deps: { pool: Pool; kek: Kek }) {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  // Parse JSON only after the secret check (preValidation runs after parsing, so keep the raw text).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });
  app.post<{ Params: { provider: string; alias: string }; Body: string }>(
    '/api/v1/channels/:provider/webhook/:alias',
    async (request, reply) => {
      if (request.params.provider !== 'bale') return reply.code(404).send();
      const row = await findAccount(deps.pool, request.params.provider, request.params.alias);
      if (!row) return reply.code(404).send();
      const address = { tenantId: row.tenant_id, name: row.secret_name };
      const secret = await readSecret(deps.pool, deps.kek, address);
      if (!secret || !sameSecret(secret, request.headers[SECRET_HEADER]))
        return reply.code(401).send();
      let json: unknown;
      try {
        json = JSON.parse(request.body);
      } catch {
        return reply.code(400).send();
      }
      const update = updateSchema.safeParse(json);
      if (!update.success) return reply.code(400).send();
      const account: ChannelAccount = { id: row.id, tenantId: row.tenant_id };
      const result = await receiveUpdate(deps.pool, account, update.data);
      return reply.code(200).send({ ok: true, duplicate: !result.stored && !result.ignored });
    },
  );
  registerUnsubscribe(app, deps);
  return app;
}
