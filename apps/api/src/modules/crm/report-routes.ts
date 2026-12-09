// GET /reports/sales/funnel and /reports/sales/win-loss (SALE-009, T-111): one pipeline's figures
// from the `sale.deal` view, counted only over deals the caller may view (`crm.deal.view` scope),
// so two users with different scopes see different totals for the same pipeline.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { userLocale } from '../orgs/index.ts';
import { DEAL_SCOPE_COLUMNS, pinnedPipelines } from './deal-board.ts';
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

async function dealGroups(pool: Pool, access: Access, key: string): Promise<DealGroup[]> {
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: DEAL_SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await pool.query<Row>(
    `SELECT pipeline_version AS version, stage, lost_reason, count(*)::int AS deals,
            coalesce(sum(amount), 0)::text AS amount
       FROM sale.deal WHERE pipeline_key = $1 AND ${scope.text}
      GROUP BY pipeline_version, stage, lost_reason`,
    [key, ...scope.values],
  );
  return rows.map((row) => ({
    version: row.version,
    stage: row.stage,
    lostReason: row.lost_reason,
    deals: row.deals,
    amount: Number(row.amount),
  }));
}

async function reportInput(pool: Pool, access: Access, key: string): Promise<ReportInput | null> {
  const published = await pipelinesAt(pool, access.tenantId);
  const pipeline = published?.pipelines.find((item) => item.key === key);
  if (!published || !pipeline) return null;
  const groups = await dealGroups(pool, access, key);
  const versions = groups.map((group) => group.version);
  const pinned = await pinnedPipelines(pool, access.tenantId, key, versions);
  return { published: pipeline, version: published.version, pinned, groups };
}

const query = z.strictObject({ pipeline_key: z.string().min(1).max(40) });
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
    app.get(
      '/reports/sales/funnel',
      { config, schema: { tags: ['crm'], querystring: query, response: { 200: funnel } } },
      async (request, reply) => {
        const access = request.access as Access;
        const input = await reportInput(options.pool, access, request.query.pipeline_key);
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
        const input = await reportInput(options.pool, access, request.query.pipeline_key);
        return input
          ? winLossReport(input, visibleFields(access))
          : sendProblem(request, reply, unknown);
      },
    );
  };
}
