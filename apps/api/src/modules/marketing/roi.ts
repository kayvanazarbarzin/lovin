// Campaign ROI (T-329, PRD AT-15; the P0 part of MKT-008): per campaign the leads attributed to it,
// how many converted, its costs, cost per lead, the revenue of its leads' won deals and the return
// on cost — under first-touch (the default, owner 2026-12-09) or last-touch attribution. Every
// figure carries its provenance: CRM counts and revenue name `crm` and the time they were read,
// costs name `cost_entry` with a sum per source, derived figures name `computed` with the formula.
// Leads without a campaign touch, and won deals without a lead or whose lead has none, form the
// `unknown` bucket. A campaign without cost entries has cost `null` (unknown), never 0.
// Multi-touch models (T-506) credit revenue from the attribution table (`credits`, one amount per
// deal and campaign); their leads are counted by first touch (`leads_model`), and a won deal in
// scope without credit falls into the unknown bucket.
import type { DealLeadLink } from '../crm/index.ts';
import type { AttributionModel } from './attribution.ts';
import type { CampaignItem, CostGroup, LeadGroup, Touches } from './roi-data.ts';

export const MODELS = ['first_touch', 'last_touch'] as const;
export type Model = (typeof MODELS)[number];
export const DEFAULT_MODEL: Model = 'first_touch';

export interface AttributedDeal {
  recordId: string;
  amount: number;
  link: DealLeadLink | null;
  /** Inside the caller's financial deal scope (decides the unknown bucket only). */
  inScope: boolean;
  touches: Touches | null;
}

export interface DealCredit {
  deal_record_id: string;
  campaign_id: string;
  amount: number;
}

export interface RoiInput {
  model: AttributionModel;
  /** Multi-touch models only: the stored credits. */
  credits: DealCredit[] | null;
  asOf: Date;
  campaigns: CampaignItem[];
  leads: LeadGroup[];
  deals: AttributedDeal[];
  costs: CostGroup[];
  /** Field policy lets the caller see deal amounts. */
  amountVisible: boolean;
  /** Holds `analytics.financial.view` at some scope (unknown revenue). */
  financial: boolean;
}

interface Tally {
  leads: number;
  converted: number;
  revenue: number;
  deals: number;
  links: Record<DealLeadLink | 'none', number>;
}

const emptyTally = (): Tally => ({
  leads: 0,
  converted: 0,
  revenue: 0,
  deals: 0,
  links: { lead_id: 0, contact_match: 0, none: 0 },
});
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

const leadsModel = (model: AttributionModel): Model =>
  model === 'last_touch' ? 'last_touch' : 'first_touch';

function creditDeals(input: RoiInput, tallyOf: (campaign: string | null) => Tally) {
  const byDeal = new Map<string, DealCredit[]>();
  for (const credit of input.credits ?? [])
    byDeal.set(credit.deal_record_id, [...(byDeal.get(credit.deal_record_id) ?? []), credit]);
  for (const deal of input.deals) {
    const credits = byDeal.get(deal.recordId);
    if (!credits) {
      if (deal.inScope) addDeal(tallyOf(null), deal, deal.amount);
      continue;
    }
    for (const credit of credits) addDeal(tallyOf(credit.campaign_id), deal, credit.amount);
  }
}

function addDeal(tally: Tally, deal: AttributedDeal, amount: number) {
  tally.revenue += amount;
  tally.deals += 1;
  tally.links[deal.link ?? 'none'] += 1;
}

function tallies(input: RoiInput) {
  const byCampaign = new Map<string, Tally>();
  const unknown = emptyTally();
  const tallyOf = (campaign: string | null) => {
    if (!campaign) return unknown;
    const tally = byCampaign.get(campaign) ?? emptyTally();
    byCampaign.set(campaign, tally);
    return tally;
  };
  const model = leadsModel(input.model);
  for (const group of input.leads) {
    const campaign = group[model];
    if (!campaign && !group.in_scope) continue;
    const tally = tallyOf(campaign);
    tally.leads += group.leads;
    tally.converted += group.converted;
  }
  if (input.credits) {
    creditDeals(input, tallyOf);
    return { byCampaign, unknown };
  }
  for (const deal of input.deals) {
    const campaign = deal.touches?.[model] ?? null;
    if (!campaign && !deal.inScope) continue;
    addDeal(tallyOf(campaign), deal, deal.amount);
  }
  return { byCampaign, unknown };
}

function figures(tally: Tally, asOf: string) {
  const count = (value: number) => ({ value, source: 'crm' as const, as_of: asOf });
  return {
    leads: count(tally.leads),
    converted: count(tally.converted),
    revenue: {
      value: round(tally.revenue, 2),
      source: 'crm' as const,
      deals: tally.deals,
      links: tally.links,
      as_of: asOf,
    },
  };
}

const computed = (value: number | null, formula: string) => ({
  value,
  source: 'computed' as const,
  formula,
});

function costFigure(campaign: CampaignItem, groups: CostGroup[], asOf: string) {
  const sources = groups.map((group) => ({
    source: group.source,
    amount: Number(group.amount),
    entries: group.entries,
    last_recorded_at: group.last_recorded_at.toISOString(),
  }));
  const entries = sources.reduce((sum, item) => sum + item.entries, 0);
  const total = sources.reduce((sum, item) => sum + item.amount, 0);
  return {
    value: entries ? round(total, 2) : null,
    currency: campaign.currency,
    source: 'cost_entry' as const,
    entries,
    sources,
    as_of: asOf,
  };
}

function campaignRow(input: RoiInput, campaign: CampaignItem, tally: Tally) {
  const asOf = input.asOf.toISOString();
  const { leads, converted, revenue } = figures(tally, asOf);
  const rate = tally.leads ? round(tally.converted / tally.leads, 4) : null;
  const row = {
    campaign_id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    currency: campaign.currency,
    leads,
    converted,
    conversion_rate: computed(rate, 'converted / leads'),
  };
  if (!campaign.financial) return row;
  const groups = input.costs.filter((group) => group.campaign_id === campaign.id);
  const cost = costFigure(campaign, groups, asOf);
  const perLead = cost.value !== null && tally.leads ? round(cost.value / tally.leads, 2) : null;
  const money = { ...row, cost, cost_per_lead: computed(perLead, 'cost / leads') };
  if (!input.amountVisible) return money;
  const roi = cost.value ? round((revenue.value - cost.value) / cost.value, 4) : null;
  return { ...money, revenue, roi: computed(roi, '(revenue - cost) / cost') };
}

export function buildRoiReport(input: RoiInput) {
  const { byCampaign, unknown } = tallies(input);
  const asOf = input.asOf.toISOString();
  const rest = figures(unknown, asOf);
  const showRevenue = input.financial && input.amountVisible;
  return {
    model: input.model,
    default_model: DEFAULT_MODEL,
    leads_model: leadsModel(input.model),
    as_of: asOf,
    campaigns: input.campaigns.map((campaign) =>
      campaignRow(input, campaign, byCampaign.get(campaign.id) ?? emptyTally()),
    ),
    unknown: {
      leads: rest.leads,
      converted: rest.converted,
      ...(showRevenue ? { revenue: rest.revenue } : {}),
    },
  };
}
