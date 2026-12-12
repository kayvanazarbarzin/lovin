// Token usage (T-525, PRD EVL-008; behind `feature.eval.production`): model tokens summed from the
// trace rows, every call (production or internal) once. `GET /ai/usage?from&to` answers per
// tenant-local day, purpose (prompt key), channel and team; usage spans every team, so it needs a
// tenant-wide `ai.prompt.view` grant (audited 403 otherwise). The worker's metric reads 24 hours.
import { grantsOf, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];

const VIEW = 'ai.prompt.view';
const FEATURE = 'feature.eval.production';
const DAY_MS = 86_400_000;
const MAX_DAYS = 92;
const instant = z.iso.datetime({ offset: true });

const usageRow = z.object({
  day: z.string(),
  purpose: z.string().nullable(),
  channel: z.string().nullable(),
  team_id: z.guid().nullable(),
  team_name: z.string().nullable(),
  calls: z.int(),
  input_tokens: z.number(),
  output_tokens: z.number(),
});

/** Tokens per tenant-local day, purpose, channel and team of the traces in [from, to). */
export async function tokenUsage(db: Queryable, input: { tenantId: string; from: Date; to: Date }) {
  const { rows } = await db.query<z.input<typeof usageRow>>(
    `SELECT to_char((t.created_at AT TIME ZONE o.timezone)::date, 'YYYY-MM-DD') AS day,
            t.purpose, t.channel, t.team_id, tm.name AS team_name, count(*)::int AS calls,
            coalesce(sum(t.input_tokens), 0)::float8 AS input_tokens,
            coalesce(sum(t.output_tokens), 0)::float8 AS output_tokens
       FROM aiml.response_trace t JOIN orgs.tenant o ON o.id = t.tenant_id
       LEFT JOIN orgs.team tm ON tm.id = t.team_id
      WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.created_at < $3
      GROUP BY 1, t.purpose, t.channel, t.team_id, tm.name
      ORDER BY 1, t.purpose NULLS FIRST, t.channel NULLS FIRST, t.team_id NULLS FIRST`,
    [input.tenantId, input.from, input.to],
  );
  return rows;
}

/** Tokens of the last 24 hours per purpose and channel (the worker's metric). */
export async function tokensLastDay(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{
    purpose: string | null;
    channel: string | null;
    input_tokens: number;
    output_tokens: number;
  }>(
    `SELECT purpose, channel, coalesce(sum(input_tokens), 0)::float8 AS input_tokens,
            coalesce(sum(output_tokens), 0)::float8 AS output_tokens
       FROM aiml.response_trace
      WHERE tenant_id = $1 AND created_at >= now() - interval '24 hours'
      GROUP BY purpose, channel`,
    [tenantId],
  );
  return rows;
}

const tenantWide = (access: Access) =>
  grantsOf(access, VIEW)?.some((grant) => grant.length === 0) ?? false;

/** The period asked for: default the last 7 days, at most 92; null when invalid. */
function periodOf(query: { from?: string | undefined; to?: string | undefined }) {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 7 * DAY_MS);
  const days = (to.getTime() - from.getTime()) / DAY_MS;
  return days > 0 && days <= MAX_DAYS ? { from, to } : null;
}

export function usageRoutes(app: App, options: { pool: Queryable; audit: AuditStore }) {
  const config = { permission: VIEW, feature: FEATURE } as const;
  const schema = {
    tags: ['ai'],
    querystring: z.object({ from: instant.optional(), to: instant.optional() }),
    response: { 200: z.object({ items: usageRow.array() }) },
  };
  app.get('/ai/usage', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    if (!tenantWide(access))
      return sendDenied(options.audit, request, reply, { status: 403, action: VIEW });
    const period = periodOf(request.query);
    if (!period) return sendProblem(request, reply, { status: 422, code: 'INVALID_PERIOD' });
    return { items: await tokenUsage(options.pool, { tenantId: access.tenantId, ...period }) };
  });
}
