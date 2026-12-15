// Webhook of admin-defined SMS panels (T-531), e.g. Melipayamak's «انتقال ترافیک»: the panel calls
// `/api/v1/channels/sms_http/webhook/{alias}` by GET (query) or POST (form or JSON). Panels sign
// nothing, so — like Rubika — the 43-character random alias is the secret: the active webhook-mode
// account is found by it before the body is read; unknown alias → 404. The definition names the
// sender, text, optional id and line fields. Without a panel id, the same sender, line and text
// within one minute count as one SMS (a panel retry). Every handled call answers `OK`, also for an
// SMS that is ignored (no number sender, no text), so the panel neither retries nor disables the URL.
// At most 600 calls a minute per caller address (429 beyond).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { minuteLimiter } from '../email/unsubscribe-routes.ts';
import { storeInbound } from '../inbound.ts';
import { definitionOf, type SmsHttpDeps } from './account.ts';
import { smsMessage } from './connector.ts';
import { textAt } from './template.ts';

const MAX_BODY = 16 * 1024;
/** Calls per minute and caller address on this public route (a panel forwards one SMS per call). */
const allow = minuteLimiter(600);

export interface SmsWebhookRequest {
  alias: string;
  query: unknown;
  /** The raw body (empty for GET). */
  body: string;
  contentType: string | undefined;
}

async function findAccount(deps: SmsHttpDeps, alias: string) {
  const { rows } = await deps.pool.query<{ id: string; tenant_id: string; name: string }>(
    `SELECT a.id, a.tenant_id, c.name FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.provider = 'sms_http' AND a.alias = $1 AND a.status = 'active'
        AND a.mode = 'webhook'`,
    [alias],
  );
  return rows[0];
}

function bodyFields(request: SmsWebhookRequest): unknown {
  if (!request.body) return {};
  if (request.contentType?.includes('json')) {
    try {
      return JSON.parse(request.body);
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(request.body));
}

const fieldOf = (source: unknown, name: string | undefined) => {
  if (!name) return null;
  const direct = (source as Record<string, unknown>)[name];
  return typeof direct === 'string' ? direct : textAt(source, name);
};

export async function smsHttpWebhook(
  deps: SmsHttpDeps,
  request: SmsWebhookRequest,
  reply: FastifyReply,
) {
  const row = await findAccount(deps, request.alias);
  if (!row) return reply.code(404).send();
  if (request.body.length > MAX_BODY) return reply.code(413).send();
  const definition = await definitionOf(deps, { tenantId: row.tenant_id, name: row.name });
  if (definition?.inbound.mode !== 'webhook') return reply.code(404).send();
  const { fields } = definition.inbound;
  const query = request.query && typeof request.query === 'object' ? request.query : {};
  const body = bodyFields(request);
  const source = { ...query, ...(body && typeof body === 'object' ? body : {}) };
  const now = Math.floor(Date.now() / 1000);
  const message = smsMessage(
    {
      from: fieldOf(source, fields.from) ?? '',
      text: fieldOf(source, fields.text) ?? '',
      id: fieldOf(source, fields.id),
      to: fieldOf(source, fields.to),
      date: now,
    },
    Math.floor(now / 60),
  );
  if (message) {
    const account = { id: row.id, tenantId: row.tenant_id, provider: 'sms_http' as const };
    await storeInbound(deps.pool, account, message);
  }
  return reply.code(200).type('text/plain').send('OK');
}

/** The GET route of the shared webhook server (POST goes through its `/:provider/webhook/:alias`
 * route, which keeps form and JSON bodies as raw text). */
export function registerSmsHttp(app: FastifyInstance, deps: SmsHttpDeps) {
  app.get<{ Params: { alias: string } }>(
    '/api/v1/channels/sms_http/webhook/:alias',
    async (request, reply) => smsHttpRoute(deps, request, reply),
  );
}

/** A GET or POST of the panel, from the Fastify request (body kept as raw text by the server). */
export function smsHttpRoute(
  deps: SmsHttpDeps,
  request: FastifyRequest<{ Params: { alias: string } }>,
  reply: FastifyReply,
) {
  if (!allow(request.ip)) return reply.code(429).send();
  const body = typeof request.body === 'string' ? request.body : '';
  const contentType = request.headers['content-type'];
  const input = { alias: request.params.alias, query: request.query, body, contentType };
  return smsHttpWebhook(deps, input, reply);
}
