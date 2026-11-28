// Public unsubscribe endpoint on the channel ingress. GET shows a confirm page and changes nothing
// (mail scanners prefetch links); POST unsubscribes, both from the page's form and from RFC 8058
// one-click clients (`List-Unsubscribe=One-Click`). Unknown alias or bad token → 404, same response
// for both. Rate-limited per client IP (AGENTS §8).
import { t } from '@lavin/i18n';
import type { Kek } from '@lavin/settings';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadEmailAccount } from './account.ts';
import { unsubscribe, UNSUBSCRIBE_PATH, verifyUnsubscribeToken } from './unsubscribe.ts';

const querySchema = z.object({ t: z.string().min(1).max(512) });
const LIMIT_PER_MINUTE = 20;

/** Fixed one-minute window per key; enough for one ingress process (no shared state needed). */
export function minuteLimiter(limit: number, now = () => Date.now()) {
  const windows = new Map<string, { start: number; count: number }>();
  return (key: string): boolean => {
    const current = now();
    const window = windows.get(key);
    if (!window || current - window.start >= 60_000) {
      if (windows.size > 10_000) windows.clear();
      windows.set(key, { start: current, count: 1 });
      return true;
    }
    window.count += 1;
    return window.count <= limit;
  };
}

function page(reply: FastifyReply, body: string) {
  return reply
    .header('content-type', 'text/html; charset=utf-8')
    .header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
    )
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .send(
      `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('email.unsubscribe.title')}</title></head>` +
        `<body style="font-family:Vazirmatn,Tahoma,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">${body}</body></html>`,
    );
}

export function registerUnsubscribe(app: FastifyInstance, deps: { pool: Pool; kek: Kek }) {
  const allow = minuteLimiter(LIMIT_PER_MINUTE);
  // Form and one-click bodies carry nothing we need; the signed token is in the URL.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_r, _b, done) => done(null, null),
  );
  const resolve = async (alias: string, query: unknown) => {
    const parsed = querySchema.safeParse(query);
    if (!parsed.success) return null;
    const account = await loadEmailAccount(deps.pool, deps.kek, { alias });
    const address = account && verifyUnsubscribeToken(account, parsed.data.t);
    return account && address ? { account, address } : null;
  };
  const route = `${UNSUBSCRIBE_PATH}/:alias`;
  app.get<{ Params: { alias: string } }>(route, async (request, reply) => {
    if (!allow(request.ip)) return reply.code(429).send();
    if (!(await resolve(request.params.alias, request.query))) return reply.code(404).send();
    return page(
      reply,
      `<h1>${t('email.unsubscribe.title')}</h1><p>${t('email.unsubscribe.confirm')}</p>` +
        `<form method="post"><button type="submit">${t('email.unsubscribe.button')}</button></form>`,
    );
  });
  app.post<{ Params: { alias: string } }>(route, async (request, reply) => {
    if (!allow(request.ip)) return reply.code(429).send();
    const target = await resolve(request.params.alias, request.query);
    if (!target) return reply.code(404).send();
    await unsubscribe(deps.pool, target.account, target.address);
    return page(
      reply,
      `<h1>${t('email.unsubscribe.title')}</h1><p>${t('email.unsubscribe.done')}</p>`,
    );
  });
}
