// Public webhook ingress (ADR-005 §Channel 3). Order matters: (1) account by random path alias and
// provider, (2) secret header checked in constant time BEFORE the body is parsed (AGENTS §8),
// (3) schema validation, (4) idempotent store, (5) fast 200. Unknown alias → 404, bad secret → 401;
// neither response says which part was wrong. Rubika has no secret header: see rubika/webhook.ts;
// plugins sign the raw body: see plugin/webhook.ts (T-548); admin-defined SMS panels sign nothing and
// may call by GET or with a form body: see sms-http/webhook.ts (T-531).
import { readSecret, type Kek } from '@lavin/settings';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { registerUnsubscribe } from './email/unsubscribe-routes.ts';
import { botInbound } from './bot-connector.ts';
import { receiveUpdate, type ChannelAccount, type Update } from './inbound.ts';
import { pluginWebhook } from './plugin/webhook.ts';
import { rubikaWebhook } from './rubika/webhook.ts';
import { registerSmsHttp, smsHttpRoute } from './sms-http/webhook.ts';
import { registerWebchat } from './webchat/routes.ts';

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

/** JSON and form bodies stay raw text: each route checks its secret before it parses anything
 * (preValidation would run after parsing). */
function keepRawBodies(app: FastifyInstance) {
  for (const type of ['application/json', 'application/x-www-form-urlencoded'])
    app.addContentTypeParser(type, { parseAs: 'string' }, (_request, body, done) => {
      done(null, body);
    });
}

export function webhookServer(deps: { pool: Pool; kek: Kek }) {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  keepRawBodies(app);
  registerSmsHttp(app, deps);
  app.post<{ Params: { provider: string; alias: string }; Body: string }>(
    '/api/v1/channels/:provider/webhook/:alias',
    async (request, reply) => {
      const { provider, alias } = request.params;
      if (provider === 'rubika')
        return rubikaWebhook(deps.pool, { alias, ip: request.ip, body: request.body }, reply);
      if (provider === 'plugin')
        return pluginWebhook(deps, { alias, headers: request.headers, body: request.body }, reply);
      if (provider === 'sms_http') return smsHttpRoute(deps, request, reply);
      if (provider !== 'bale' && provider !== 'telegram') return reply.code(404).send();
      const row = await findAccount(deps.pool, provider, alias);
      if (!row) return reply.code(404).send();
      const address = { tenantId: row.tenant_id, name: row.secret_name };
      const secret = await readSecret(deps.pool, deps.kek, address);
      if (!secret || !botInbound.verifyInbound(request.headers, secret))
        return reply.code(401).send();
      let json: unknown;
      try {
        json = JSON.parse(request.body);
      } catch {
        return reply.code(400).send();
      }
      const update = botInbound.receive(json) as Update | null;
      if (!update) return reply.code(400).send();
      const account: ChannelAccount = { id: row.id, tenantId: row.tenant_id, provider };
      const result = await receiveUpdate(deps.pool, account, update);
      return reply.code(200).send({ ok: true, duplicate: !result.stored && !result.ignored });
    },
  );
  registerUnsubscribe(app, deps);
  registerWebchat(app, deps);
  return app;
}
