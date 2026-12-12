// /sales/forecast (T-504, behind `feature.sales.forecast`): the forecast of one Jalali month or
// quarter per owner of one type (`sales.quota.view` scope), the deals behind one owner's figures
// (`crm.deal.view` scope) and one owner's weekly trend (the snapshots of quotas the caller sees).
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dealFieldsVisible } from '../crm/index.ts';
import { forecastDrilldown, forecastReport } from './forecast-report.ts';
import {
  forecastDeal,
  forecastDealsQuery,
  forecastOut,
  forecastQuery,
  trendPoint,
  trendQuery,
} from './forecast-schema.ts';
import { FEATURE, QUOTA_SCOPE, VIEW, type QuotaOptions } from './quota-store.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['sales'];
const config = { permission: VIEW, feature: FEATURE } as const;
const TREND_WEEKS = 26;

interface TrendRow {
  week_start: string;
  target_amount: number;
  currency: string;
  closed_won: number;
  weighted: number;
  commit: number;
  best_case: number;
  pipeline: number;
}

async function trend(options: QuotaOptions, access: Access, query: z.infer<typeof trendQuery>) {
  if (!dealFieldsVisible(access).amount) return [];
  const scope = scopeFilter(access, VIEW, { columns: QUOTA_SCOPE, firstParameter: 5 });
  const { rows } = await options.pool.query<TrendRow>(
    `SELECT * FROM (
       SELECT to_char(s.week_start, 'YYYY-MM-DD') AS week_start,
              s.target_amount::float8 AS target_amount, s.currency,
              s.closed_won::float8 AS closed_won, s.weighted::float8 AS weighted,
              s.commit_amount::float8 AS commit, s.best_case::float8 AS best_case,
              s.pipeline::float8 AS pipeline
         FROM sale.forecast_snapshot s
         JOIN sale.quota q ON q.id = s.quota_id
         JOIN orgs.team t ON t.id = q.team_id
        WHERE s.tenant_id = $1 AND s.owner_type = $2 AND s.owner_id = $3 AND ${scope.text}
        ORDER BY s.week_start DESC LIMIT $4) recent
      ORDER BY week_start`,
    [access.tenantId, query.owner_type, query.owner_id, TREND_WEEKS, ...scope.values],
  );
  return rows;
}

function report(app: App, options: QuotaOptions) {
  app.get(
    '/sales/forecast',
    { config, schema: { tags, querystring: forecastQuery, response: { 200: forecastOut } } },
    async (request) => {
      const { query } = request;
      const { window, items } = await forecastReport(options.pool, request.access as Access, query);
      const { kind, year, number } = query;
      const starts_at = window.startsAt.toISOString();
      const ends_at = window.endsAt.toISOString();
      return { period: { kind, year, number, starts_at, ends_at }, by: query.by, items };
    },
  );
}

export function forecastRoutes(app: App, options: QuotaOptions) {
  report(app, options);
  const deals = z.object({ items: z.array(forecastDeal) });
  app.get(
    '/sales/forecast/deals',
    { config, schema: { tags, querystring: forecastDealsQuery, response: { 200: deals } } },
    async (request) => ({
      items: await forecastDrilldown(options.pool, request.access as Access, request.query),
    }),
  );
  const points = z.object({ items: z.array(trendPoint) });
  app.get(
    '/sales/forecast/trend',
    { config, schema: { tags, querystring: trendQuery, response: { 200: points } } },
    async (request) => ({
      items: await trend(options, request.access as Access, request.query),
    }),
  );
}
