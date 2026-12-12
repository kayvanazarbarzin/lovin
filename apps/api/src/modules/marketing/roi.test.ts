// T-329: the ROI report from counted leads, attributed won deals and cost groups — first-touch and
// last-touch credit different campaigns; unknown bucket; cost unknown without entries; money
// figures only for the financial scope and a visible deal amount.
import { describe, expect, it } from 'vitest';
import type { CampaignItem, CostGroup, LeadGroup } from './roi-data.ts';
import { buildRoiReport, type AttributedDeal, type RoiInput } from './roi.ts';

const asOf = new Date('2027-01-20T10:00:00Z');
const campaign = (id: string, financial = true): CampaignItem => ({
  id,
  name: id,
  status: 'running',
  currency: 'IRR',
  financial,
});
// a = 3 leads first-touched by A (2 of them last-touched by B), 1 converted; b = 1 lead only B.
const leads: LeadGroup[] = [
  { first_touch: 'A', last_touch: 'A', in_scope: true, leads: 1, converted: 0 },
  { first_touch: 'A', last_touch: 'B', in_scope: true, leads: 2, converted: 1 },
  { first_touch: 'B', last_touch: 'B', in_scope: false, leads: 1, converted: 1 },
  { first_touch: null, last_touch: null, in_scope: true, leads: 4, converted: 1 },
  { first_touch: null, last_touch: null, in_scope: false, leads: 9, converted: 9 },
];
const touches = { first_touch: 'A', last_touch: 'B' };
const deals: AttributedDeal[] = [
  { recordId: '1', amount: 1000, link: 'lead_id', inScope: true, touches },
  { recordId: '2', amount: 500, link: 'contact_match', inScope: false, touches },
  { recordId: '3', amount: 300, link: null, inScope: true, touches: null },
  {
    recordId: '4',
    amount: 700,
    link: 'lead_id',
    inScope: true,
    touches: { first_touch: null, last_touch: null },
  },
  { recordId: '5', amount: 9999, link: null, inScope: false, touches: null },
];
const costs: CostGroup[] = [
  { campaign_id: 'A', source: 'invoice', amount: '600.00', entries: 2, last_recorded_at: asOf },
  { campaign_id: 'A', source: 'ads', amount: '300.50', entries: 1, last_recorded_at: asOf },
];
const input = (patch: Partial<RoiInput> = {}): RoiInput => ({
  model: 'first_touch',
  credits: null,
  asOf,
  campaigns: [campaign('A'), campaign('B')],
  leads,
  deals,
  costs,
  amountVisible: true,
  financial: true,
  ...patch,
});
const at = asOf.toISOString();

describe('buildRoiReport', () => {
  it('first-touch: hand-computed figures with provenance', () => {
    const report = buildRoiReport(input());
    expect(report.default_model).toBe('first_touch');
    const [a, b] = report.campaigns;
    expect(a).toMatchObject({
      leads: { value: 3, source: 'crm', as_of: at },
      converted: { value: 1, source: 'crm', as_of: at },
      conversion_rate: { value: 0.3333, source: 'computed', formula: 'converted / leads' },
      cost: { value: 900.5, currency: 'IRR', source: 'cost_entry', entries: 3 },
      cost_per_lead: { value: 300.17, source: 'computed' },
      revenue: { value: 1500, deals: 2, links: { lead_id: 1, contact_match: 1, none: 0 } },
      roi: { value: 0.6657, formula: '(revenue - cost) / cost' },
    });
    expect(a).toMatchObject({ cost: { sources: [{ source: 'invoice' }, { source: 'ads' }] } });
    expect(b).toMatchObject({
      leads: { value: 1 },
      revenue: { value: 0, deals: 0 },
      cost: { value: null, entries: 0 },
      cost_per_lead: { value: null },
      roi: { value: null },
    });
    expect(report.unknown).toEqual({
      leads: { value: 4, source: 'crm', as_of: at },
      converted: { value: 1, source: 'crm', as_of: at },
      revenue: {
        value: 1000,
        source: 'crm',
        deals: 2,
        links: { lead_id: 1, contact_match: 0, none: 1 },
        as_of: at,
      },
    });
  });

  it('last-touch credits the latest campaign', () => {
    const [a, b] = buildRoiReport(input({ model: 'last_touch' })).campaigns;
    expect(a).toMatchObject({
      leads: { value: 1 },
      converted: { value: 0 },
      revenue: { value: 0 },
    });
    expect(b).toMatchObject({
      leads: { value: 3 },
      converted: { value: 2 },
      revenue: { value: 1500 },
    });
  });

  it('multi-touch models credit the stored amounts and count leads by first touch', () => {
    const credits = [
      { deal_record_id: '1', campaign_id: 'A', amount: 600 },
      { deal_record_id: '1', campaign_id: 'B', amount: 400 },
      { deal_record_id: '2', campaign_id: 'B', amount: 500 },
    ];
    const report = buildRoiReport(input({ model: 'linear', credits }));
    expect(report.leads_model).toBe('first_touch');
    const [a, b] = report.campaigns;
    expect(a).toMatchObject({ leads: { value: 3 }, revenue: { value: 600, deals: 1 } });
    expect(b).toMatchObject({ leads: { value: 1 }, revenue: { value: 900, deals: 2 } });
    expect(report.unknown).toMatchObject({ revenue: { value: 1000, deals: 2 } });
  });

  it('hides money outside the financial scope and when deal amounts are masked', () => {
    const none = buildRoiReport(input({ campaigns: [campaign('A', false)], financial: false }));
    expect(Object.keys(none.campaigns[0] ?? {})).not.toContain('cost');
    expect(Object.keys(none.campaigns[0] ?? {})).not.toContain('revenue');
    expect(none.unknown).not.toHaveProperty('revenue');
    const masked = buildRoiReport(input({ amountVisible: false }));
    expect(masked.campaigns[0]).toHaveProperty('cost');
    expect(masked.campaigns[0]).not.toHaveProperty('revenue');
    expect(masked.campaigns[0]).not.toHaveProperty('roi');
    expect(masked.unknown).not.toHaveProperty('revenue');
  });
});
