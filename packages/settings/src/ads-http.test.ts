import { describe, expect, it } from 'vitest';
import { adsHttpSchema, parseAdsHttpDefinition } from './ads-http.ts';

const definition = {
  request: {
    method: 'GET',
    url: 'https://ads.example.com/v1/report?account={account}&from={from}&to={to_jalali}',
    headers: { Authorization: 'Bearer {api_key}' },
  },
  items: 'data.rows',
  fields: { ad_set_id: 'id', day: 'date', spend: 'cost', impressions: 'views', clicks: 'clicks' },
  secrets: { api_key: 'k'.repeat(24) },
};

describe('ad platform connector definitions (T-508)', () => {
  it('accepts a definition and fills the defaults', () => {
    const parsed = adsHttpSchema.parse(definition);
    expect(parsed.spend_unit).toBe('unit');
    expect(parsed.lookback_days).toBe(3);
    expect(parseAdsHttpDefinition(JSON.stringify(definition))?.items).toBe('data.rows');
  });

  it('refuses a missing secret, an unknown placeholder and a templated host', () => {
    expect(adsHttpSchema.safeParse({ ...definition, secrets: {} }).success).toBe(false);
    const unknown = { ...definition.request, url: 'https://ads.example.com/{line}' };
    expect(adsHttpSchema.safeParse({ ...definition, request: unknown }).success).toBe(false);
    const host = { ...definition.request, url: 'https://{account}.example.com/report' };
    expect(adsHttpSchema.safeParse({ ...definition, request: host }).success).toBe(false);
    expect(adsHttpSchema.safeParse({ ...definition, lookback_days: 31 }).success).toBe(false);
    expect(parseAdsHttpDefinition('not json')).toBeNull();
  });
});
