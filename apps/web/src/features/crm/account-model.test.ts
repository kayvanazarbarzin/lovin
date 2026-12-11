import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { accountDisplay, countryName, isIran, type AccountChoices } from './account-model.ts';
import type { CrmRecord } from './model.ts';

const choices: AccountChoices = {
  customer_types: [{ key: 'company', label: 'شرکت خصوصی' }],
  tiers: [{ key: 'key', label: 'کلیدی' }],
  industries: [{ key: 'software', label: 'نرم‌افزار' }],
};
const base: CrmRecord = {
  id: '5d3c1e0a-1b2c-4d5e-8f90-a1b2c3d4e5f6',
  team_id: null,
  owner_id: null,
  version: 1,
  created_at: '2026-12-11T08:00:00Z',
};
const t = translator('fa');

describe('account display (T-536)', () => {
  it('shows list labels, the country name and the province name', () => {
    const record = {
      ...base,
      customer_type: 'company',
      tier: 'key',
      industry: 'software',
      country: 'IR',
      province: 'tehran',
    };
    expect(accountDisplay(record, { choices, t, locale: 'fa' })).toEqual({
      customer_type: 'شرکت خصوصی',
      tier: 'کلیدی',
      industry: 'نرم‌افزار',
      country: countryName('IR', 'fa'),
      province: 'تهران',
    });
  });

  it('a value outside the lists and a province abroad show as stored', () => {
    const record = { ...base, industry: 'فروشگاه زنجیره‌ای', country: 'DE', province: 'Bayern' };
    expect(accountDisplay(record, { choices, t, locale: 'en' })).toMatchObject({
      industry: 'فروشگاه زنجیره‌ای',
      country: 'Germany',
      province: 'Bayern',
    });
    expect(accountDisplay(base, { choices, t, locale: 'fa' })).toEqual({});
  });

  it('an account without a country is in Iran', () => {
    expect(isIran(undefined)).toBe(true);
    expect(isIran('ir')).toBe(true);
    expect(isIran('DE')).toBe(false);
  });
});
