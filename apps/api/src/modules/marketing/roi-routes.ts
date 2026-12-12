// `GET /reports/marketing/roi` (T-329, PRD AT-15, `marketing.analytics.view`): campaign ROI under
// first-touch (default) or last-touch attribution, for the campaigns in the caller's scope (or
// one, `campaign_id`). Cost and cost per lead need `analytics.financial.view` on the campaign;
// revenue and ROI also a visible deal amount. Unknown revenue = won deals in the caller's
// financial scope that no campaign can be credited with. Linear, time-decay and position-based
// (T-506, behind `feature.marketing.attribution`) read the credits of the last attribution refresh.
import { hasPermission, type Access } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dealFieldsVisible, wonDeals } from '../crm/index.ts';
import { FINANCIAL } from './costs.ts';
import { sendProblem } from '../../problem.ts';
import { ATTRIBUTION_MODELS, MULTI_TOUCH, type AttributionModel } from './attribution.ts';
import { ATTRIBUTION_FEATURE } from './attribution-data.ts';
import { lastRefresh } from './attribution-report.ts';
import type { MarketingOptions } from './options.ts';
import { campaignsOf, costGroups, leadGroups, touchesOf } from './roi-data.ts';
import { buildRoiReport, DEFAULT_MODEL, MODELS, type DealCredit } from './roi.ts';

const asOf = z.iso.datetime();
const crmCount = z.object({ value: z.int(), source: z.literal('crm'), as_of: asOf });
const computed = z.object({
  value: z.number().nullable(),
  source: z.literal('computed'),
  formula: z.string(),
});
const revenue = z.object({
  value: z.number(),
  source: z.literal('crm'),
  deals: z.int(),
  links: z.object({ lead_id: z.int(), contact_match: z.int(), none: z.int() }),
  as_of: asOf,
});
const cost = z.object({
  value: z.number().nullable(),
  currency: z.string(),
  source: z.literal('cost_entry'),
  entries: z.int(),
  sources: z.array(
    z.object({
      source: z.string(),
      amount: z.number(),
      entries: z.int(),
      last_recorded_at: asOf,
    }),
  ),
  as_of: asOf,
});
const campaignRoi = z.object({
  campaign_id: z.guid(),
  name: z.string(),
  status: z.string(),
  currency: z.string(),
  leads: crmCount,
  converted: crmCount,
  conversion_rate: computed,
  cost: cost.optional(),
  cost_per_lead: computed.optional(),
  revenue: revenue.optional(),
  roi: computed.optional(),
});
const roiReport = z.object({
  model: z.enum(ATTRIBUTION_MODELS),
  default_model: z.enum(MODELS),
  leads_model: z.enum(MODELS),
  credits_refreshed_at: z.iso.datetime().nullable().optional(),
  as_of: asOf,
  campaigns: z.array(campaignRoi),
  unknown: z.object({ leads: crmCount, converted: crmCount, revenue: revenue.optional() }),
});

/** Stored credits of a multi-touch model, summed per deal and campaign. */
async function dealCredits(options: MarketingOptions, tenantId: string, model: AttributionModel) {
  const { rows } = await options.pool.query<DealCredit & { amount: string }>(
    `SELECT deal_record_id, campaign_id, sum(credit)::text AS amount
       FROM mktg.attribution_credit WHERE tenant_id = $1 AND model = $2
      GROUP BY deal_record_id, campaign_id`,
    [tenantId, model],
  );
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

async function readReport(
  options: MarketingOptions,
  access: Access,
  query: { model: AttributionModel; campaignId: string | null },
) {
  const asOf = new Date();
  const campaigns = await campaignsOf(options.pool, access, query.campaignId);
  const ids = campaigns.map((campaign) => campaign.id);
  const won = await wonDeals(options.pool, access, FINANCIAL);
  const linked = won.filter((deal) => deal.leadRecordId);
  const touches = await touchesOf(
    options.pool,
    access.tenantId,
    linked.map((deal) => deal.leadRecordId as string),
  );
  const touchOf = new Map(linked.map((deal, index) => [deal, touches[index] ?? null]));
  const multi = MULTI_TOUCH.includes(query.model);
  const refresh = multi ? await lastRefresh(options.pool, access.tenantId) : null;
  const report = buildRoiReport({
    model: query.model,
    credits: multi ? await dealCredits(options, access.tenantId, query.model) : null,
    asOf,
    campaigns,
    leads: await leadGroups(options.pool, access),
    deals: won.map((deal) => ({ ...deal, touches: touchOf.get(deal) ?? null })),
    costs: await costGroups(options.pool, access.tenantId, ids),
    amountVisible: dealFieldsVisible(access).amount,
    financial: hasPermission(access, FINANCIAL),
  });
  if (!multi) return report;
  return { ...report, credits_refreshed_at: refresh?.refreshed_at.toISOString() ?? null };
}

export function roiRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'marketing.analytics.view' } as const;
    const querystring = z.object({
      model: z.enum(ATTRIBUTION_MODELS).default(DEFAULT_MODEL),
      campaign_id: z.guid().optional(),
    });
    const schema = { tags: ['marketing'], querystring, response: { 200: roiReport } };
    app.get('/reports/marketing/roi', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const multi = MULTI_TOUCH.includes(request.query.model);
      if (multi && !(await isFeatureEnabled(options.pool, access.tenantId, ATTRIBUTION_FEATURE)))
        return sendProblem(request, reply, { status: 404, code: 'FEATURE_DISABLED' });
      return readReport(options, access, {
        model: request.query.model,
        campaignId: request.query.campaign_id ?? null,
      });
    });
  };
}
