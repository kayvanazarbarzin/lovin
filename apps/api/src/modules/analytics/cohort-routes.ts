// Lead cohort routes (T-507, SALE-010; behind `feature.sales.forecast`, `analytics.dashboard.view`):
// `GET /reports/sales/cohorts?from&to&team_id&territory_id` and its drilldown
// `GET /reports/sales/cohorts/leads?month=YYYY-MM&offset=0..12` (same filters).
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { LAST_OFFSET } from './cohort.ts';
import { cohortDrilldown, cohortReport, type CohortQuery } from './cohort-report.ts';
import { periodError, periodValid, resolveFilters } from './filters.ts';
import { DASHBOARD, type AnalyticsOptions } from './options.ts';
import { leadItem, listOf } from './schemas.ts';

export const COHORT_FEATURE = 'feature.sales.forecast' as const;
const DAY = 86_400_000;
const tags = ['analytics'];
const config = { permission: DASHBOARD, feature: COHORT_FEATURE } as const;
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const cohortFields = z.object({
  from: instant.optional(),
  to: instant.optional(),
  team_id: z.guid().optional(),
  territory_id: z.guid().optional(),
});
const query = cohortFields.refine(periodValid, periodError());
const drillQuery = cohortFields
  .extend({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u),
    offset: z.coerce.number().int().min(0).max(LAST_OFFSET).optional(),
  })
  .refine(periodValid, periodError());

const option = z.object({ id: z.guid(), name: z.string() });
const cell = z.object({ offset: z.int(), converted: z.int(), revenue: z.number().optional() });
const cohortView = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  team_id: z.guid().nullable(),
  territory_id: z.guid().nullable(),
  rows: z.array(
    z.object({
      month: z.string(),
      leads: z.int(),
      converted: z.int(),
      conversion_rate: z.number().nullable(),
      revenue: z.number().optional(),
      cells: z.array(cell),
    }),
  ),
  options: z.object({ teams: z.array(option), territories: z.array(option) }),
});
const cohortLead = leadItem.extend({ offset: z.int().nullable() });

/** The period (default the last 365 days) and the tenant's zone. */
export async function cohortQuery(
  options: AnalyticsOptions,
  access: Access,
  input: z.infer<typeof cohortFields>,
): Promise<CohortQuery> {
  const to = input.to ?? new Date();
  const from = input.from ?? new Date(to.getTime() - 365 * DAY);
  const filters = await resolveFilters(options.pool, access.tenantId, { from, to });
  return {
    from,
    to,
    teamId: input.team_id ?? null,
    territoryId: input.territory_id ?? null,
    timeZone: filters.timeZone,
  };
}

export function cohortRoutes(options: AnalyticsOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, querystring: query, response: { 200: cohortView } };
    app.get('/reports/sales/cohorts', { config, schema }, async (request) => {
      const access = request.access as Access;
      return cohortReport(options.pool, access, await cohortQuery(options, access, request.query));
    });
    const drill = { tags, querystring: drillQuery, response: { 200: listOf(cohortLead) } };
    app.get('/reports/sales/cohorts/leads', { config, schema: drill }, async (request) => {
      const access = request.access as Access;
      const base = await cohortQuery(options, access, request.query);
      return cohortDrilldown(options.pool, access, {
        ...base,
        month: request.query.month,
        offset: request.query.offset ?? null,
      });
    });
  };
}
