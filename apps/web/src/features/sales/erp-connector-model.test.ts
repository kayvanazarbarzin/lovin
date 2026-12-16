import { translator } from '@lavin/i18n';
import { erpHttpSchema } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import {
  definitionText,
  detailText,
  erpBody,
  healthKey,
  SAMPLE_DEFINITION,
  testText,
  type ErpConnectorView,
} from './erp-connector-model.ts';

const t = translator('fa');
const view: ErpConnectorView = {
  connector: null,
  definition: null,
  records: { customer: 0, product: 0, invoice: 0 },
};

describe('ERP connector page model (T-509)', () => {
  it('starts from a sample the API accepts once its secrets are set', () => {
    const sample = JSON.parse(definitionText(view)) as object;
    expect(sample).toEqual(SAMPLE_DEFINITION);
    const secrets = { username: 'sales', password: 'not-a-real-one' };
    expect(erpHttpSchema.safeParse({ ...sample, secrets }).success).toBe(true);
  });

  it('shows a stored definition without the names of its secrets', () => {
    const stored = {
      ...view,
      definition: { customer: { items: 'rows' }, secrets_set: ['password' as const] },
    };
    expect(JSON.parse(definitionText(stored))).toEqual({ customer: { items: 'rows' } });
  });

  it('builds the body with only the secrets typed in, and refuses bad JSON or interval', () => {
    const form = {
      enabled: true,
      interval: '30',
      definition: '{"customer":{}}',
      secrets: { username: ' u ', password: '' },
    };
    expect(erpBody(form)).toEqual({
      enabled: true,
      interval_minutes: 30,
      definition: { customer: {} },
      secrets: { username: 'u' },
    });
    expect(erpBody({ ...form, definition: '{' })).toBeNull();
    expect(erpBody({ ...form, definition: '[]' })).toBeNull();
    expect(erpBody({ ...form, interval: 'پانزده' })).toBeNull();
  });

  it('names the health and explains failures in Persian', () => {
    expect(healthKey(null)).toBe('erpConnector.health.none');
    const state = {
      enabled: true,
      interval_minutes: 15,
      health: 'down' as const,
      health_detail: null,
      checked_at: null,
      synced_at: null,
      failures: 1,
      retry_at: null,
    };
    expect(healthKey(state)).toBe('erpConnector.health.down');
    expect(detailText('customer failed: 401', t)).toBe(
      'خواندن مشتریان: ERP با کد HTTP ۴۰۱ پاسخ داد',
    );
    expect(detailText('login failed: no session', t)).toBe('ورود: نشستی برنگرداند');
    expect(detailText('invoice failed', t)).toBe('خواندن فاکتورها: پاسخ قابل خواندن نبود');
    expect(detailText('definition_missing', t)).toBe('تعریفی ذخیره نشده است');
  });

  it('summarises a test read', () => {
    const ok = testText({ ok: true, items: { customer: 100, product: 7 } }, t);
    expect(ok).toContain('۱۰۰ مشتری، ۷ کالا');
    expect(ok).toContain('— فاکتور');
    expect(testText({ ok: false, detail: 'product failed: unreachable' }, t)).toBe(
      'آزمایش ناموفق بود: خواندن کالاها: ERP پاسخ نداد',
    );
  });
});
