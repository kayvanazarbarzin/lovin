// Public webchat ingress (T-208, ADR-005 §Channel 2). The widget script is served from the Lavin host;
// every `/public/webchat/{alias}/*` call must come from an origin on the account's allowlist (else
// 403) and gets CORS only for that origin. Sessions are anonymous (consent first, signed visitor
// token); messages enter the same inbound pipeline (`storeInbound` → `message.received.v1`); replies
// are read back by polling. Strict CSP/no-store on every answer; per-IP rate limits (→ 429).
import { readFileSync } from 'node:fs';
import { normalizePersian, t } from '@lavin/i18n';
import { readSecret, type Kek } from '@lavin/settings';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { minuteLimiter } from '../email/unsubscribe-routes.ts';
import { storeInbound } from '../inbound.ts';
import { issueVisitorToken, verifyVisitorToken } from './token.ts';
import { visitorMessages } from './messages.ts';

const WIDGET = readFileSync(new URL('./widget.js', import.meta.url));
const LIMITS = { session: minuteLimiter(10), send: minuteLimiter(20), read: minuteLimiter(120) };
const settingsSchema = z.object({
  allowed_origins: z.array(z.string()).default([]),
  consent_text: z.string().max(1000).optional(),
});
const sessionBody = z.strictObject({ consent: z.literal(true) });
const messageBody = z.strictObject({
  text: z.string().trim().min(1).max(2000).transform(normalizePersian),
  client_msg_id: z.uuid(),
});
const readQuery = z.object({ after: z.iso.datetime({ offset: true }).optional() });

interface Deps {
  pool: Pool;
  kek: Kek;
}

export interface WebchatAccount {
  id: string;
  tenantId: string;
  secret: string;
  settings: z.infer<typeof settingsSchema>;
}

type AliasRequest = FastifyRequest<{ Params: { alias: string }; Body: unknown }>;

function secure(reply: FastifyReply) {
  return reply
    .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .header('cache-control', 'no-store');
}

async function loadAccount(deps: Deps, alias: string): Promise<WebchatAccount | null> {
  const { rows } = await deps.pool.query<{
    id: string;
    tenant_id: string;
    settings: unknown;
    name: string;
  }>(
    `SELECT a.id, a.tenant_id, a.settings, s.name FROM chnl.account a
       JOIN conf.secret_ref s ON s.id = a.webhook_secret_ref AND s.revoked_at IS NULL
      WHERE a.provider = 'webchat' AND a.alias = $1 AND a.status = 'active'`,
    [alias],
  );
  const row = rows[0];
  const settings = settingsSchema.safeParse(row?.settings);
  if (!row || !settings.success) return null;
  const secret = await readSecret(deps.pool, deps.kek, { tenantId: row.tenant_id, name: row.name });
  return secret ? { id: row.id, tenantId: row.tenant_id, secret, settings: settings.data } : null;
}

/** The account when the caller's Origin is allowed (CORS headers set), else a sent 403/404. */
async function guard(deps: Deps, request: AliasRequest, reply: FastifyReply) {
  secure(reply);
  const account = await loadAccount(deps, request.params.alias);
  if (!account) {
    await reply.code(404).send();
    return null;
  }
  const origin = request.headers.origin;
  if (!origin || !account.settings.allowed_origins.includes(origin)) {
    await reply.code(403).send();
    return null;
  }
  reply.header('access-control-allow-origin', origin).header('vary', 'Origin');
  return account;
}

function limited(limiter: (key: string) => boolean, request: AliasRequest, reply: FastifyReply) {
  if (limiter(`${request.params.alias}:${request.ip}`)) return false;
  void reply.code(429).header('retry-after', '60').send();
  return true;
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T | null {
  try {
    const result = schema.safeParse(typeof body === 'string' ? JSON.parse(body) : body);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function visitorOf(account: WebchatAccount, request: AliasRequest) {
  const header = request.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return token ? verifyVisitorToken(account.secret, account.id, token) : null;
}

export function registerWebchat(app: FastifyInstance, deps: Deps) {
  app.get('/public/webchat/widget.js', (_request, reply) =>
    secure(reply)
      .header('cache-control', 'public, max-age=300')
      .type('text/javascript; charset=utf-8')
      .send(WIDGET),
  );
  app.options<{ Params: { alias: string } }>('/public/webchat/:alias/*', async (request, reply) => {
    if (!(await guard(deps, request, reply))) return reply;
    return reply
      .code(204)
      .header('access-control-allow-methods', 'GET, POST')
      .header('access-control-allow-headers', 'authorization, content-type')
      .header('access-control-max-age', '600')
      .send();
  });
  app.get<{ Params: { alias: string } }>(
    '/public/webchat/:alias/config',
    async (request, reply) => {
      const account = await guard(deps, request, reply);
      if (!account) return reply;
      const labels = Object.fromEntries(
        (['title', 'open', 'close', 'consent_accept', 'placeholder', 'send', 'error'] as const).map(
          (key) => [key, t(`webchat.${key}`)],
        ),
      );
      return { consent_text: account.settings.consent_text ?? t('webchat.consent'), labels };
    },
  );
  registerSessionAndMessages(app, deps);
}

async function receiveMessage(deps: Deps, request: AliasRequest, reply: FastifyReply) {
  const account = await guard(deps, request, reply);
  if (!account || limited(LIMITS.send, request, reply)) return reply;
  const visitor = visitorOf(account, request);
  if (!visitor) return reply.code(401).send();
  const body = parse(messageBody, request.body);
  if (!body) return reply.code(400).send();
  const target = { id: account.id, tenantId: account.tenantId, provider: 'webchat' as const };
  const result = await storeInbound(deps.pool, target, {
    chatId: visitor,
    externalId: `${visitor}:${body.client_msg_id}`,
    senderId: visitor,
    text: body.text,
    attachments: [],
    date: Math.floor(Date.now() / 1000),
  });
  return reply.code(202).send({ duplicate: !result.stored });
}

function registerSessionAndMessages(app: FastifyInstance, deps: Deps) {
  app.post<{ Params: { alias: string } }>(
    '/public/webchat/:alias/sessions',
    async (request, reply) => {
      const account = await guard(deps, request, reply);
      if (!account || limited(LIMITS.session, request, reply)) return reply;
      if (!parse(sessionBody, request.body)) return reply.code(400).send();
      const { visitorId, token } = issueVisitorToken(account.secret, account.id);
      return reply.code(201).send({ visitor_id: visitorId, token });
    },
  );
  app.post<{ Params: { alias: string } }>('/public/webchat/:alias/messages', (request, reply) =>
    receiveMessage(deps, request, reply),
  );
  app.get<{ Params: { alias: string } }>(
    '/public/webchat/:alias/messages',
    async (request, reply) => {
      const account = await guard(deps, request, reply);
      if (!account || limited(LIMITS.read, request, reply)) return reply;
      const visitor = visitorOf(account, request);
      if (!visitor) return reply.code(401).send();
      const query = readQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send();
      return {
        messages: await visitorMessages(deps.pool, account, { visitor, after: query.data.after }),
      };
    },
  );
}
