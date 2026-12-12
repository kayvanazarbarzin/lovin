import { describe, expect, it } from 'vitest';
import { pickModel, roiColumns, type RoiReport } from './attribution-model.ts';

describe('attribution model choice', () => {
  it('offers multi-touch models only while the flag is on', () => {
    expect(pickModel('linear', true)).toBe('linear');
    expect(pickModel('linear', false)).toBe('first_touch');
    expect(pickModel('last_touch', false)).toBe('last_touch');
    expect(pickModel(['x'], true)).toBe('first_touch');
    expect(pickModel(undefined, true)).toBe('first_touch');
  });

  it('shows money columns only when a campaign carries them', () => {
    const figure = { value: 1 };
    const campaign = {
      campaign_id: 'c',
      name: 'n',
      currency: 'IRR',
      leads: figure,
      converted: figure,
      conversion_rate: figure,
    };
    const report = {
      model: 'first_touch',
      leads_model: 'first_touch',
      as_of: '2027-01-01T00:00:00Z',
      campaigns: [campaign],
      unknown: { leads: figure, converted: figure },
    } satisfies RoiReport;
    expect(roiColumns(report)).toEqual(['leads', 'converted', 'conversion_rate']);
    const paid = { ...report, campaigns: [{ ...campaign, cost: figure, revenue: figure }] };
    expect(roiColumns(paid)).toEqual(['leads', 'converted', 'conversion_rate', 'cost', 'revenue']);
  });
});
