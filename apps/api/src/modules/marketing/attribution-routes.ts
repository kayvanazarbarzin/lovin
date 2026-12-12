// Attribution report routes (T-506, MKT-008, SALE-010; behind `feature.marketing.attribution`,
// `marketing.analytics.view`): `GET /reports/marketing/attribution?model&campaign_id` reads the
// credits of the last refresh; `POST /reports/marketing/attribution/refresh` recomputes the
// tenant's credits now (the worker also does every hour). A refresh less than a minute old is
// returned as is, so repeated clicks cost one computation.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ATTRIBUTION_MODELS } from './attribution.ts';
import { ATTRIBUTION_FEATURE, refreshAttribution } from './attribution-data.ts';
import { attributionReport, lastRefresh } from './attribution-report.ts';
import type { MarketingOptions } from './options.ts';

const tags = ['marketing'];
const config = { permission: 'marketing.analytics.view', feature: ATTRIBUTION_FEATURE } as const;
const MIN_INTERVAL_MS = 60_000;

const credit = { deals: z.number(), touches: z.int(), revenue: z.number().optional() };
const report = z.object({
  model: z.enum(ATTRIBUTION_MODELS),
  refreshed_at: z.iso.datetime().nullable(),
  lookback_days: z.int().nullable(),
  half_life_days: z.int().nullable(),
  campaigns: z.array(
    z.object({
      campaign_id: z.guid(),
      name: z.string(),
      currency: z.string(),
      ...credit,
      channels: z.array(z.object({ channel: z.string(), ...credit })),
    }),
  ),
  unattributed: z.object({ deals: z.int(), revenue: z.number().optional() }).optional(),
});
const refreshed = z.object({
  refreshed_at: z.iso.datetime(),
  lookback_days: z.int(),
  half_life_days: z.int(),
});

export function attributionRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const querystring = z.object({
      model: z.enum(ATTRIBUTION_MODELS).default('first_touch'),
      campaign_id: z.guid().optional(),
    });
    const schema = { tags, querystring, response: { 200: report } };
    app.get('/reports/marketing/attribution', { config, schema }, async (request) =>
      attributionReport(options.pool, request.access as Access, {
        model: request.query.model,
        campaignId: request.query.campaign_id ?? null,
      }),
    );
    const refresh = { tags, response: { 200: refreshed } };
    app.post(
      '/reports/marketing/attribution/refresh',
      { config, schema: refresh },
      async (request) => {
        const tenantId = (request.access as Access).tenantId;
        const last = await lastRefresh(options.pool, tenantId);
        if (!last || Date.now() - last.refreshed_at.getTime() >= MIN_INTERVAL_MS)
          await refreshAttribution(options.pool, tenantId);
        const now = await lastRefresh(options.pool, tenantId);
        if (!now) throw new Error('attribution refresh left no row');
        return { ...now, refreshed_at: now.refreshed_at.toISOString() };
      },
    );
  };
}
