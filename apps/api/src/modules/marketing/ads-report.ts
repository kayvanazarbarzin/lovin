// The ad report (T-505, MKT-008): per campaign and channel (UTM source) impressions, clicks, leads,
// spend, cost per lead (CPL), won deals, cost per acquisition (CAC = spend / won deals), revenue
// and return on ad spend (ROAS = revenue / spend), plus a total per campaign. Every figure names
// its source and data-quality label; a figure built from rows of mixed labels carries the weakest
// (estimated < manual < import < api); CRM counts and revenue are `api` (read from the system of
// record). No rows → value null (unknown), never 0. Spend and the figures built on it need
// `analytics.financial.view` on the campaign; revenue and ROAS also a visible deal amount.
import { weakest, type Label } from './ad-platforms.ts';
import type { ChannelLeads, SpendGroup } from './ads-data.ts';
import type { CampaignItem } from './roi-data.ts';
import type { Model } from './roi.ts';

export interface ChannelDeal {
  campaign_id: string;
  channel: string;
  amount: number;
}

export interface AdReportInput {
  model: Model;
  asOf: Date;
  campaigns: CampaignItem[];
  leads: ChannelLeads[];
  deals: ChannelDeal[];
  spend: SpendGroup[];
  /** Field policy lets the caller see deal amounts. */
  amountVisible: boolean;
}

interface Tally {
  leads: number;
  won: number;
  revenue: number;
  spend: SpendGroup[];
}

interface Figure {
  value: number | null;
  label: Label | null;
  source: 'crm' | 'ads' | 'computed';
  formula?: string;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const crm = (value: number): Figure => ({ value, label: 'api', source: 'crm' });
const computed = (value: number | null, formula: string, inputs: Figure[]): Figure => ({
  value,
  label: weakest(inputs.flatMap((input) => (input.label ? [input.label] : []))),
  source: 'computed',
  formula,
});

function adCount(groups: SpendGroup[], key: 'impressions' | 'clicks'): Figure {
  const rows = groups.filter((group) => group[key] !== null);
  if (!rows.length) return { value: null, label: null, source: 'ads' };
  const value = sum(rows.map((group) => Number(group[key])));
  return { value, label: weakest(rows.map((group) => group.label)), source: 'ads' };
}

function spendFigure(groups: SpendGroup[]) {
  const provenance = groups.map((group) => ({
    source: group.source,
    label: group.label,
    rows: group.rows,
    amount: Number(group.spend),
  }));
  const value = groups.length ? round(sum(provenance.map((item) => item.amount)), 2) : null;
  const label = weakest(groups.map((group) => group.label));
  return { value, label, source: 'ads' as const, provenance };
}

const ratio = (top: number | null, bottom: number | null, digits: number) =>
  top !== null && bottom ? round(top / bottom, digits) : null;

function channelRow(input: AdReportInput, campaign: CampaignItem, tally: Tally) {
  const leads = crm(tally.leads);
  const row = {
    impressions: adCount(tally.spend, 'impressions'),
    clicks: adCount(tally.spend, 'clicks'),
    leads,
  };
  if (!campaign.financial) return row;
  const spend = spendFigure(tally.spend);
  const won = crm(tally.won);
  const money = {
    ...row,
    spend,
    cost_per_lead: computed(ratio(spend.value, tally.leads, 2), 'spend / leads', [spend, leads]),
    won,
    cac: computed(ratio(spend.value, tally.won, 2), 'spend / won', [spend, won]),
  };
  if (!input.amountVisible) return money;
  const revenue = crm(round(tally.revenue, 2));
  const roas = computed(ratio(revenue.value, spend.value, 4), 'revenue / spend', [revenue, spend]);
  return { ...money, revenue, roas };
}

const emptyTally = (): Tally => ({ leads: 0, won: 0, revenue: 0, spend: [] });

function talliesOf(input: AdReportInput, campaignId: string) {
  const tallies = new Map<string, Tally>();
  const tallyOf = (channel: string) => {
    const tally = tallies.get(channel) ?? emptyTally();
    tallies.set(channel, tally);
    return tally;
  };
  for (const group of input.leads)
    if (group.campaign_id === campaignId) tallyOf(group.channel).leads += group.leads;
  for (const deal of input.deals)
    if (deal.campaign_id === campaignId) {
      const tally = tallyOf(deal.channel);
      tally.won += 1;
      tally.revenue += deal.amount;
    }
  for (const group of input.spend)
    if (group.campaign_id === campaignId) tallyOf(group.channel).spend.push(group);
  return tallies;
}

function totalOf(tallies: Tally[]): Tally {
  return {
    leads: sum(tallies.map((tally) => tally.leads)),
    won: sum(tallies.map((tally) => tally.won)),
    revenue: sum(tallies.map((tally) => tally.revenue)),
    spend: tallies.flatMap((tally) => tally.spend),
  };
}

function campaignReport(input: AdReportInput, campaign: CampaignItem) {
  const tallies = talliesOf(input, campaign.id);
  // Named channels in order, the unassigned one ('') last.
  const keys = [...tallies.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  return {
    campaign_id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    currency: campaign.currency,
    channels: keys.map((channel) => ({
      channel,
      ...channelRow(input, campaign, tallies.get(channel) ?? emptyTally()),
    })),
    total: channelRow(input, campaign, totalOf([...tallies.values()])),
  };
}

export function buildAdReport(input: AdReportInput) {
  return {
    model: input.model,
    as_of: input.asOf.toISOString(),
    campaigns: input.campaigns.map((campaign) => campaignReport(input, campaign)),
  };
}
