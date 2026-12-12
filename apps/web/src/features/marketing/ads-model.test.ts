import { describe, expect, it } from 'vitest';
import { adAccountBody, adSetBody, templateHref, visibleKeys, type AdReport } from './ads-model.ts';

const UNIT = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

describe('ads model', () => {
  it('builds an account body; a blank UTM source is left to the API default', () => {
    const form = {
      business_unit_id: UNIT,
      platform: 'yektanet',
      external_id: ' YK-1 ',
      name: 'یکتانت',
      currency: 'irr',
      utm_source: ' ',
    };
    expect(adAccountBody(form)).toEqual({
      ok: true,
      value: {
        business_unit_id: UNIT,
        platform: 'yektanet',
        external_id: 'YK-1',
        name: 'یکتانت',
        currency: 'IRR',
      },
    });
    expect(adAccountBody({ ...form, platform: 'tiktok' }).ok).toBe(false);
    expect(adAccountBody({ ...form, currency: 'ریال' }).ok).toBe(false);
  });

  it('checks the ad set shape', () => {
    const form = { ad_account_id: UNIT, campaign_id: OTHER, external_id: 'ad-7', name: 'بنر' };
    expect(adSetBody(form).ok).toBe(true);
    expect(adSetBody({ ...form, campaign_id: '' }).ok).toBe(false);
  });

  it('shows only the figure columns the report carries; templates download as CSV', () => {
    const report: AdReport = {
      model: 'first_touch',
      as_of: '2027-01-01T00:00:00Z',
      campaigns: [
        {
          campaign_id: UNIT,
          name: 'نوروز',
          currency: 'IRR',
          channels: [],
          total: {
            impressions: { value: 1, label: 'import', source: 'ads' },
            clicks: { value: 1, label: 'import', source: 'ads' },
            leads: { value: 1, label: 'api', source: 'crm' },
          },
        },
      ],
    };
    expect(visibleKeys(report)).toEqual(['impressions', 'clicks', 'leads']);
    expect(decodeURIComponent(templateHref('a,b').split(',').slice(1).join(','))).toBe(
      '\uFEFFa,b\n',
    );
  });
});
