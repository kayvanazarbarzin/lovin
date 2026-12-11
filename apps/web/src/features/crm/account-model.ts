// What an account's classification and address read as (T-536): list keys become the tenant's
// labels, a country code its name in the UI language, an Iranian province code its UI text. A value
// no longer in a list (or written before the lists) shows as stored.
import { isIranProvince, type Locale, type Translate } from '@lavin/i18n';
import { DEFAULT_COUNTRY, type AccountField, type CrmRecord } from './model.ts';

export interface Choice {
  key: string;
  label: string;
}
export interface AccountChoices {
  customer_types: Choice[];
  tiers: Choice[];
  industries: Choice[];
}
export const NO_CHOICES: AccountChoices = { customer_types: [], tiers: [], industries: [] };

/** Filters of the account list: classification keys, the province code and a group key (T-537). */
export const ACCOUNT_FILTERS = ['customer_type', 'tier', 'industry', 'province', 'group'] as const;
export type AccountFilter = (typeof ACCOUNT_FILTERS)[number];
export const FILTER_VALUE = /^[a-z0-9_]{1,40}$/u;

export const LIST_OF: Readonly<
  Record<'customer_type' | 'tier' | 'industry', keyof AccountChoices>
> = { customer_type: 'customer_types', tier: 'tiers', industry: 'industries' };

export const choiceLabel = (items: Choice[], key: string) =>
  items.find((item) => item.key === key)?.label ?? key;

export const isIran = (country: string | undefined) =>
  (country || DEFAULT_COUNTRY).toUpperCase() === DEFAULT_COUNTRY;

/** The country's name in the UI language, else its code. */
export function countryName(code: string, locale: Locale) {
  try {
    return (
      new Intl.DisplayNames([locale === 'fa' ? 'fa-IR' : 'en'], { type: 'region' }).of(code) ?? code
    );
  } catch {
    return code;
  }
}

export function provinceName(province: string, country: string | undefined, t: Translate) {
  return isIran(country) && isIranProvince(province) ? t(`province.${province}`) : province;
}

/** The text each account field shows; absent fields are left out. */
export function accountDisplay(
  record: CrmRecord,
  context: { choices: AccountChoices; t: Translate; locale: Locale },
): Partial<Record<AccountField, string>> {
  const shown: Partial<Record<AccountField, string>> = {};
  for (const field of ['customer_type', 'tier', 'industry'] as const) {
    const value = record[field];
    if (value) shown[field] = choiceLabel(context.choices[LIST_OF[field]], value);
  }
  if (record.country) shown.country = countryName(record.country, context.locale);
  if (record.province) shown.province = provinceName(record.province, record.country, context.t);
  return shown;
}
