// The ad report and the platform templates (T-505, MKT-008, behind `feature.marketing.ads`,
// `marketing.analytics.view`): `GET /marketing/ad-platforms` lists each platform's CSV template
// header; `GET /reports/marketing/ads?model=first_touch|last_touch` gives per campaign in the
// caller's scope and per channel the figures of `ads-report.ts` with their labels.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dealFieldsVisible, wonDeals } from '../crm/index.ts';
import { PLATFORMS, templateHeader } from './ad-platforms.ts';
import { adReport, platformView } from './ad-schemas.ts';
import { ANALYTICS, FEATURE } from './ads.ts';
import { channelLeads, spendGroups } from './ads-data.ts';
import { buildAdReport, type ChannelDeal } from './ads-report.ts';
import { FINANCIAL } from './costs.ts';
import type { MarketingOptions } from './options.ts';
import { campaignsOf, touchesOf } from './roi-data.ts';
import { DEFAULT_MODEL, MODELS, type Model } from './roi.ts';

const tags = ['marketing'];
const config = { permission: ANALYTICS, feature: FEATURE } as const;

/** Won deals credited to a campaign (as in the ROI report), with the channel of the touch. */
async function channelDeals(options: MarketingOptions, access: Access, model: Model) {
  const won = await wonDeals(options.pool, access, FINANCIAL);
  const linked = won.filter((deal) => deal.leadRecordId);
  const leadIds = linked.map((deal) => deal.leadRecordId as string);
  const touches = await touchesOf(options.pool, access.tenantId, leadIds);
  const deals: ChannelDeal[] = [];
  linked.forEach((deal, index) => {
    const touch = touches[index];
    const campaign = touch?.[model];
    if (!touch || !campaign) return;
    const channel = touch[`${model}_source`] ?? '';
    deals.push({ campaign_id: campaign, channel, amount: deal.amount });
  });
  return deals;
}

async function readReport(options: MarketingOptions, access: Access, model: Model) {
  const asOf = new Date();
  const campaigns = await campaignsOf(options.pool, access, null);
  const campaignIds = campaigns.map((campaign) => campaign.id);
  return buildAdReport({
    model,
    asOf,
    campaigns,
    leads: await channelLeads(options.pool, { tenantId: access.tenantId, model }),
    deals: await channelDeals(options, access, model),
    spend: await spendGroups(options.pool, { tenantId: access.tenantId, campaignIds }),
    amountVisible: dealFieldsVisible(access).amount,
  });
}

export function adReportRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const platforms = { 200: z.object({ items: z.array(platformView) }) };
    app.get('/marketing/ad-platforms', { config, schema: { tags, response: platforms } }, () => ({
      items: PLATFORMS.map((platform) => ({ platform, template: templateHeader(platform) })),
    }));
    const querystring = z.object({ model: z.enum(MODELS).default(DEFAULT_MODEL) });
    const schema = { tags, querystring, response: { 200: adReport } };
    app.get('/reports/marketing/ads', { config, schema }, (request) =>
      readReport(options, request.access as Access, request.query.model),
    );
  };
}
