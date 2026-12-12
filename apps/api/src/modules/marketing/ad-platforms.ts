// Ad platforms and their CSV templates (T-505, MKT-008). A template names, per column the import
// reads, the header(s) the platform's daily report uses; headers are compared lower-cased, without
// a parenthesised suffix ("Amount spent (USD)" → "amount spent") and Persian-normalized, so the
// file can come straight from the platform's export with the header on its first row. The first
// header of each column is the one the downloadable template uses. `estimated` is optional in
// every template (yes/no) and marks figures that are estimates.
import { normalizePersian } from '@lavin/i18n';

export const PLATFORMS = ['yektanet', 'tapsell', 'google_ads', 'meta', 'other'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const LABELS = ['api', 'import', 'manual', 'estimated'] as const;
export type Label = (typeof LABELS)[number];

/** Weakest first: a total built from mixed rows is only as good as its weakest row. */
const STRENGTH: Record<Label, number> = { estimated: 0, manual: 1, import: 2, api: 3 };

export function weakest(labels: Iterable<Label>): Label | null {
  let result: Label | null = null;
  for (const label of labels) if (!result || STRENGTH[label] < STRENGTH[result]) result = label;
  return result;
}

export const AD_COLUMNS = [
  'day',
  'ad_set_id',
  'ad_set_name',
  'spend',
  'impressions',
  'clicks',
  'currency',
  'estimated',
] as const;
export type AdColumn = (typeof AD_COLUMNS)[number];
export const REQUIRED_AD_COLUMNS: readonly AdColumn[] = [
  'day',
  'ad_set_id',
  'spend',
  'impressions',
  'clicks',
];

type Headers = Partial<Record<AdColumn, readonly string[]>>;

const ESTIMATED_FA = ['برآورد', 'estimated'];
const ESTIMATED = ['estimated', 'برآورد'];

export const TEMPLATES: Record<Platform, Headers> = {
  yektanet: {
    day: ['تاریخ'],
    ad_set_id: ['شناسه تبلیغ'],
    ad_set_name: ['عنوان تبلیغ'],
    spend: ['هزینه'],
    impressions: ['نمایش'],
    clicks: ['کلیک'],
    estimated: ESTIMATED_FA,
  },
  tapsell: {
    day: ['تاریخ'],
    ad_set_id: ['شناسه کمپین'],
    ad_set_name: ['نام کمپین'],
    spend: ['هزینه'],
    impressions: ['تعداد نمایش'],
    clicks: ['تعداد کلیک'],
    estimated: ESTIMATED_FA,
  },
  google_ads: {
    day: ['Day'],
    ad_set_id: ['Ad group ID'],
    ad_set_name: ['Ad group'],
    spend: ['Cost'],
    impressions: ['Impr.', 'Impressions'],
    clicks: ['Clicks'],
    currency: ['Currency code'],
    estimated: ESTIMATED,
  },
  meta: {
    day: ['Day', 'Reporting starts'],
    ad_set_id: ['Ad set ID'],
    ad_set_name: ['Ad set name'],
    spend: ['Amount spent'],
    impressions: ['Impressions'],
    clicks: ['Clicks (all)', 'Link clicks'],
    currency: ['Currency'],
    estimated: ESTIMATED,
  },
  other: {
    day: ['day'],
    ad_set_id: ['ad_set_id'],
    ad_set_name: ['ad_set_name'],
    spend: ['spend'],
    impressions: ['impressions'],
    clicks: ['clicks'],
    currency: ['currency'],
    estimated: ESTIMATED,
  },
};

export const headerKey = (text: string) =>
  normalizePersian(text)
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** The column a header names in the platform's template, if any. */
export function columnOf(platform: Platform, header: string): AdColumn | undefined {
  const key = headerKey(header);
  const headers = TEMPLATES[platform];
  return AD_COLUMNS.find((column) => headers[column]?.some((name) => headerKey(name) === key));
}

/** The downloadable template's header line (columns the platform exports, then `estimated`). */
export function templateHeader(platform: Platform) {
  const headers = TEMPLATES[platform];
  return AD_COLUMNS.flatMap((column) => headers[column]?.slice(0, 1) ?? []).join(',');
}
