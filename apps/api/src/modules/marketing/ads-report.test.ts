import { describe, expect, it } from 'vitest';
import type { SpendGroup } from './ads-data.ts';
import { buildAdReport, type AdReportInput } from './ads-report.ts';

const campaign = { id: 'c1', name: 'نوروز', status: 'running', currency: 'IRR', financial: true };
const spend = (channel: string, label: SpendGroup['label'], amount: string): SpendGroup => ({
  campaign_id: 'c1',
  channel,
  label,
  source: `csv:${channel}`,
  spend: amount,
  impressions: label === 'manual' ? null : '1000',
  clicks: label === 'manual' ? null : '50',
  rows: 2,
});

const input = (more: Partial<AdReportInput> = {}): AdReportInput => ({
  model: 'first_touch',
  asOf: new Date('2027-01-01T00:00:00Z'),
  campaigns: [campaign],
  leads: [
    { campaign_id: 'c1', channel: 'yektanet', leads: 4 },
    { campaign_id: 'c1', channel: '', leads: 1 },
  ],
  deals: [{ campaign_id: 'c1', channel: 'yektanet', amount: 6_000_000 }],
  spend: [spend('yektanet', 'import', '2000000'), spend('tapsell', 'estimated', '500000')],
  amountVisible: true,
  ...more,
});

describe('buildAdReport', () => {
  it('computes CPL, CAC and ROAS per channel and labels the total with the weakest row', () => {
    const [row] = buildAdReport(input()).campaigns;
    const yektanet = row?.channels.find((item) => item.channel === 'yektanet');
    expect(row?.channels.map((item) => item.channel)).toEqual(['tapsell', 'yektanet', '']);
    expect(yektanet).toMatchObject({
      impressions: { value: 1000, label: 'import' },
      leads: { value: 4, label: 'api', source: 'crm' },
      spend: { value: 2_000_000, label: 'import' },
      cost_per_lead: { value: 500_000, label: 'import', formula: 'spend / leads' },
      won: { value: 1 },
      cac: { value: 2_000_000, label: 'import' },
      revenue: { value: 6_000_000, label: 'api' },
      roas: { value: 3, label: 'import' },
    });
    expect(row?.total).toMatchObject({
      impressions: { value: 2000, label: 'estimated' },
      leads: { value: 5 },
      spend: { value: 2_500_000, label: 'estimated' },
      cost_per_lead: { value: 500_000, label: 'estimated' },
      roas: { value: 2.4, label: 'estimated' },
    });
  });

  it('leaves unknown figures null and hides money outside the financial scope', () => {
    const report = buildAdReport(input({ spend: [] }));
    const total = report.campaigns[0]?.total;
    expect(total).toMatchObject({
      impressions: { value: null, label: null },
      spend: { value: null, label: null },
      cost_per_lead: { value: null },
    });
    const hidden = buildAdReport(input({ campaigns: [{ ...campaign, financial: false }] }));
    expect(Object.keys(hidden.campaigns[0]?.total ?? {})).toEqual([
      'impressions',
      'clicks',
      'leads',
    ]);
    const noAmount = buildAdReport(input({ amountVisible: false })).campaigns[0]?.total;
    expect(noAmount).not.toHaveProperty('revenue');
    expect(noAmount).toHaveProperty('cac');
  });
});
