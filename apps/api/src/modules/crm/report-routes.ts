// GET /reports/sales/funnel and /reports/sales/win-loss (SALE-009, T-111): one pipeline's figures
// from the `sale.deal` view, counted only over deals the caller may view (`crm.deal.view` scope),
// so two users with different scopes see different totals for the same pipeline. `group` (T-537)
// keeps the deals whose account is in that customer group (needs `crm.group.view`).
import { hasPermission, scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { userLocale } from '../orgs/index.ts';
import { DEAL_SCOPE_COLUMNS, DEAL_TEAM_JOIN, pinnedPipelines } from './deal-board.ts';
import {
  funnelReport,
  visibleFields,
  winLossReport,
  type DealGroup,
  type ReportInput,
} from './deal-report.ts';
import { pipelinesAt } from './deals.ts';
import type { CrmOptions } from './options.ts';

interface Row {
  version: number;
  stage: string;
  lost_reason: string | null;
  deals: number;
  amount: string;
}

// With a customer group (T-537), only deals whose account is a member now are counted.
const IN_GROUP = `EXISTS (SELECT 1 FROM sale.crm_record c
    JOIN sale.customer_group g ON g.tenant_id = c.tenant_id AND g.key = $2 AND g.deleted_at IS NULL
    JOIN sale.customer_group_member m ON m.group_id = g.id AND m.member
     AND m.account_id::text = c.fields->>'account_id'
   WHERE c.tenant_id = d.tenant_id AND c.entity = 'deal' AND c.record_id = d.record_id)`;

async function dealGroups(pool: Pool, access: Access, filter: Filter): Promise<DealGroup[]> {
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: DEAL_SCOPE_COLUMNS,
    firstParameter: 3,
  });
  const { rows } = await pool.query<Row>(
    `SELECT d.pipeline_version AS version, d.stage, d.lost_reason, count(*)::int AS deals,
            coalesce(sum(d.amount), 0)::text AS amount
       FROM sale.deal d ${DEAL_TEAM_JOIN} WHERE d.pipeline_key = $1
        AND ($2::text IS NULL OR ${IN_GROUP}) AND ${scope.text}
      GROUP BY d.pipeline_version, d.stage, d.lost_reason`,
    [filter.pipeline_key, filter.group ?? null, ...scope.values],
  );
  return rows.map((row) => ({
    version: row.version,
    stage: row.stage,
    lostReason: row.lost_reason,
    deals: row.deals,
    amount: Number(row.amount),
  }));
}

async function reportInput(
  pool: Pool,
  access: Access,
  filter: Filter,
): Promise<ReportInput | null> {
  const published = await pipelinesAt(pool, access.tenantId);
  const pipeline = published?.pipelines.find((item) => item.key === filter.pipeline_key);
  if (!published || !pipeline) return null;
  const groups = await dealGroups(pool, access, filter);
  const versions = groups.map((group) => group.version);
  const pinned = await pinnedPipelines(pool, access.tenantId, filter.pipeline_key, versions);
  return { published: pipeline, version: published.version, pinned, groups };
}

const query = z.strictObject({
  pipeline_key: z.string().min(1).max(40),
  group: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/u)
    .optional(),
});
type Filter = z.infer<typeof query>;
const money = { amount: z.number().optional(), weighted_amount: z.number().optional() };
const funnel = z.object({
  pipeline_key: z.string(),
  name: z.string(),
  version: z.int(),
  stages: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      probability: z.int(),
      outcome: z.enum(['won', 'lost']).nullable(),
      deals: z.int(),
      ...money,
    }),
  ),
  open: z.object({ deals: z.int(), ...money }),
});
const closed = z.object({ deals: z.int(), amount: z.number().optional() });
const winLoss = z.object({
  pipeline_key: z.string(),
  version: z.int(),
  won: closed,
  lost: closed,
  win_rate: z.number().nullable(),
  lost_reasons: z.array(closed.extend({ reason: z.string().nullable() })).optional(),
});

export function reportRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.deal.view' as const };
    const unknown = { status: 404, code: 'UNKNOWN_PIPELINE' };
    const denial = { status: 403 as const, action: 'crm.group.view' };
    app.get(
      '/reports/sales/funnel',
      { config, schema: { tags: ['crm'], querystring: query, response: { 200: funnel } } },
      async (request, reply) => {
        const access = request.access as Access;
        if (request.query.group && !hasPermission(access, 'crm.group.view'))
          return sendDenied(options.audit, request, reply, denial);
        const input = await reportInput(options.pool, access, request.query);
        return input
          ? funnelReport(input, visibleFields(access), await userLocale(options.pool, access))
          : sendProblem(request, reply, unknown);
      },
    );
    app.get(
      '/reports/sales/win-loss',
      { config, schema: { tags: ['crm'], querystring: query, response: { 200: winLoss } } },
      async (request, reply) => {
        const access = request.access as Access;
        if (request.query.group && !hasPermission(access, 'crm.group.view'))
          return sendDenied(options.audit, request, reply, denial);
        const input = await reportInput(options.pool, access, request.query);
        return input
          ? winLossReport(input, visibleFields(access))
          : sendProblem(request, reply, unknown);
      },
    );
  };
}
