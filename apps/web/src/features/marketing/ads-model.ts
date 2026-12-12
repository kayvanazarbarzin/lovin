// Shapes and form rules of the ads page (T-505, MKT-008): ad accounts with their ad sets, the
// platform CSV templates and the ad report whose every figure has a data-quality label. Forms are
// checked here for shape only; the API decides scope, currency and every rule.
export const AD_PLATFORMS = ['yektanet', 'tapsell', 'google_ads', 'meta', 'other'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];
export type AdLabel = 'api' | 'import' | 'manual' | 'estimated';

export interface AdSet {
  id: string;
  ad_account_id: string;
  campaign_id: string;
  touchpoint_id: string | null;
  external_id: string;
  name: string;
}

export interface AdAccount {
  id: string;
  business_unit_id: string;
  platform: AdPlatform;
  external_id: string;
  name: string;
  currency: string;
  utm_source: string;
  ad_sets: AdSet[];
}

export interface PlatformTemplate {
  platform: AdPlatform;
  template: string;
}

export interface AdFigure {
  value: number | null;
  label: AdLabel | null;
  source: 'crm' | 'ads' | 'computed';
  formula?: string;
}

export const FIGURE_KEYS = [
  'impressions',
  'clicks',
  'leads',
  'spend',
  'cost_per_lead',
  'won',
  'cac',
  'revenue',
  'roas',
] as const;
export type FigureKey = (typeof FIGURE_KEYS)[number];
export type AdFigures = Partial<Record<FigureKey, AdFigure>>;

export interface AdCampaignReport {
  campaign_id: string;
  name: string;
  currency: string;
  channels: (AdFigures & { channel: string })[];
  total: AdFigures;
}

export interface AdReport {
  model: 'first_touch' | 'last_touch';
  as_of: string;
  campaigns: AdCampaignReport[];
}

/** Figure columns any campaign of the report carries (money only for the financial scope). */
export function visibleKeys(report: AdReport): FigureKey[] {
  return FIGURE_KEYS.filter((key) => report.campaigns.some((campaign) => key in campaign.total));
}

/** A data URL for the platform's CSV template (UTF-8 BOM so spreadsheet apps read Persian). */
export const templateHref = (template: string) =>
  `data:text/csv;charset=utf-8,${encodeURIComponent(`\uFEFF${template}\n`)}`;

export interface AdAccountForm {
  business_unit_id: string;
  platform: string;
  external_id: string;
  name: string;
  currency: string;
  utm_source: string;
}

export interface AdSetForm {
  ad_account_id: string;
  campaign_id: string;
  external_id: string;
  name: string;
}

type Body<T> = { ok: true; value: T } | { ok: false };
const filled = (value: string, max: number) => value.trim().length > 0 && value.length <= max;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function adAccountBody(form: AdAccountForm): Body<Record<string, string>> {
  const currency = form.currency.trim().toUpperCase();
  const ok =
    UUID.test(form.business_unit_id) &&
    (AD_PLATFORMS as readonly string[]).includes(form.platform) &&
    filled(form.external_id, 100) &&
    filled(form.name, 200) &&
    /^[A-Z]{3}$/u.test(currency) &&
    form.utm_source.length <= 100;
  if (!ok) return { ok: false };
  const value: Record<string, string> = {
    business_unit_id: form.business_unit_id,
    platform: form.platform,
    external_id: form.external_id.trim(),
    name: form.name.trim(),
    currency,
  };
  if (form.utm_source.trim()) value['utm_source'] = form.utm_source.trim();
  return { ok: true, value };
}

export function adSetBody(form: AdSetForm): Body<AdSetForm> {
  const ok =
    UUID.test(form.ad_account_id) &&
    UUID.test(form.campaign_id) &&
    filled(form.external_id, 100) &&
    filled(form.name, 200);
  if (!ok) return { ok: false };
  return {
    ok: true,
    value: { ...form, external_id: form.external_id.trim(), name: form.name.trim() },
  };
}
