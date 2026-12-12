// Dashboard API (T-330, `analytics.dashboard.view`): `GET /reports/dashboard` with the figures of
// the caller's scope, and the drilldowns `GET /reports/dashboard/leads|deals` (≤ 200 rows, newest
// first, `truncated` when more match) under the same filters.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { cohortRoutes } from './cohort-routes.ts';
import { dashboard } from './dashboard.ts';
import { dealDrilldown, leadDrilldown } from './drilldown.ts';
import { filterQuery, resolveFilters } from './filters.ts';
import { exportRoutes } from './export-routes.ts';
import { ATTRIBUTION_MODELS } from '../marketing/index.ts';
import { DASHBOARD, type AnalyticsOptions } from './options.ts';
import { dashboardView, dealItem, leadItem, listOf } from './schemas.ts';

const tags = ['analytics'];
const config = { permission: DASHBOARD } as const;
const leadQuery = filterQuery.and(
  z.object({ status: z.string().max(40).optional(), owner_id: z.guid().optional() }),
);
const dashboardQuery = filterQuery.and(
  z.object({ attribution_model: z.enum(ATTRIBUTION_MODELS).optional() }),
);
const dealQuery = filterQuery.and(
  z.object({ outcome: z.enum(['open', 'won', 'lost']).optional(), owner_id: z.guid().optional() }),
);

export function analyticsRoutes(options: AnalyticsOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(exportRoutes(options));
    await app.register(cohortRoutes(options));
    const schema = { tags, querystring: dashboardQuery, response: { 200: dashboardView } };
    app.get('/reports/dashboard', { config, schema }, async (request) => {
      const access = request.access as Access;
      return dashboard(
        options.pool,
        access,
        await resolveFilters(options.pool, access.tenantId, request.query),
        request.query.attribution_model,
      );
    });
    const leads = { tags, querystring: leadQuery, response: { 200: listOf(leadItem) } };
    app.get('/reports/dashboard/leads', { config, schema: leads }, async (request) => {
      const access = request.access as Access;
      const filters = await resolveFilters(options.pool, access.tenantId, request.query);
      const { status, owner_id: ownerId } = request.query;
      return leadDrilldown(options.pool, access, {
        ...filters,
        status: status ?? null,
        ownerId: ownerId ?? null,
      });
    });
    const deals = { tags, querystring: dealQuery, response: { 200: listOf(dealItem) } };
    app.get('/reports/dashboard/deals', { config, schema: deals }, async (request) => {
      const access = request.access as Access;
      const filters = await resolveFilters(options.pool, access.tenantId, request.query);
      const { outcome, owner_id: ownerId } = request.query;
      return dealDrilldown(options.pool, access, {
        ...filters,
        outcome: outcome ?? null,
        ownerId: ownerId ?? null,
      });
    });
  };
}
