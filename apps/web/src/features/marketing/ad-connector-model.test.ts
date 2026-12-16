import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  connectorBody,
  definitionText,
  detailText,
  healthKey,
  testText,
  type AdConnectorItem,
} from './ad-connector-model.ts';

const t = translator('fa');
const item: AdConnectorItem = {
  id: '00000000-0000-4000-8000-000000000001',
  platform: 'yektanet',
  external_id: 'yk-1',
  name: 'یکتانت',
  currency: 'IRR',
  connector: null,
  definition: null,
};

describe('ad connector page model (T-508)', () => {
  it('starts from the sample and shows a stored definition without its secret names', () => {
    expect(JSON.parse(definitionText(item))).toHaveProperty('request.method', 'GET');
    const stored = { ...item, definition: { items: 'rows', secrets_set: ['api_key' as const] } };
    expect(JSON.parse(definitionText(stored))).toEqual({ items: 'rows' });
  });

  it('builds the body with only the secrets typed in', () => {
    const body = connectorBody({
      enabled: true,
      definition: '{"items":"data"}',
      secrets: { api_key: ' key ', password: '' },
    });
    expect(body).toEqual({
      enabled: true,
      definition: { items: 'data' },
      secrets: { api_key: 'key' },
    });
    expect(connectorBody({ enabled: false, definition: '[1]', secrets: {} })).toBeNull();
    expect(connectorBody({ enabled: false, definition: '{', secrets: {} })).toBeNull();
  });

  it('turns health and test details into text', () => {
    expect(healthKey(null)).toBe('adConnectors.health.none');
    expect(detailText('401', t)).toContain('۴۰۱');
    expect(detailText('unknown_ad_sets:3', t)).toContain('۳');
    expect(detailText('invalid_answer:day:invalid_date', t)).toContain('invalid_date');
    expect(detailText('address_not_allowed', t)).toContain('https');
    expect(detailText('something_new', t)).toBe('something_new');
    const ok = testText({ ok: true, from: 'a', to: 'b', rows: 2, unknown: 1 }, t, (day) => day);
    expect(ok).toContain('۲');
    expect(testText({ ok: false, detail: 'unreachable' }, t, (day) => day)).toContain('پاسخ نداد');
  });
});
