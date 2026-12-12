// Request/response shapes of ad accounts, ad sets, daily figures and the ad report (T-505): money
// is a decimal string on input and a number in the report, days are Gregorian `YYYY-MM-DD`, text
// is Persian-normalized here, an account's UTM source is normalized as touchpoint UTM is.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import { LABELS, PLATFORMS } from './ad-platforms.ts';
import { MODELS } from './roi.ts';
import { normalizeUtmValue } from './utm.ts';

const text = (max: number) => z.string().trim().min(1).max(max).transform(normalizePersian);
const currency = z.string().regex(/^[A-Z]{3}$/);

export const adAccountCreate = z.strictObject({
  business_unit_id: z.guid(),
  platform: z.enum(PLATFORMS),
  external_id: text(100),
  name: text(200),
  currency,
  utm_source: z.string().trim().min(1).max(100).transform(normalizeUtmValue).optional(),
});

export const adSetCreate = z.strictObject({
  ad_account_id: z.guid(),
  campaign_id: z.guid(),
  touchpoint_id: z.guid().optional(),
  external_id: text(100),
  name: text(200),
});

export const figurePut = z.strictObject({
  spend: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/),
  impressions: z.int().min(0),
  clicks: z.int().min(0),
  source: text(100),
  estimated: z.boolean().default(false),
});

export const figureParams = z.object({
  id: z.guid(),
  day: z.iso.date(),
});

const datetime = z.iso.datetime();

export const adSetView = z.object({
  id: z.guid(),
  ad_account_id: z.guid(),
  campaign_id: z.guid(),
  touchpoint_id: z.guid().nullable(),
  external_id: z.string(),
  name: z.string(),
  created_at: datetime,
});

export const adAccountView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  platform: z.enum(PLATFORMS),
  external_id: z.string(),
  name: z.string(),
  currency: z.string(),
  utm_source: z.string(),
  created_by: z.guid(),
  created_at: datetime,
});

export const adAccountListView = adAccountView.extend({ ad_sets: z.array(adSetView) });

export const platformView = z.object({
  platform: z.enum(PLATFORMS),
  template: z.string(),
});

const label = z.enum(LABELS).nullable();
const figure = z.object({
  value: z.number().nullable(),
  label,
  source: z.enum(['crm', 'ads', 'computed']),
  formula: z.string().optional(),
});
const spend = figure.extend({
  provenance: z.array(
    z.object({ source: z.string(), label: z.enum(LABELS), rows: z.int(), amount: z.number() }),
  ),
});
const figures = {
  impressions: figure,
  clicks: figure,
  leads: figure,
  spend: spend.optional(),
  cost_per_lead: figure.optional(),
  won: figure.optional(),
  cac: figure.optional(),
  revenue: figure.optional(),
  roas: figure.optional(),
};

export const adReport = z.object({
  model: z.enum(MODELS),
  as_of: datetime,
  campaigns: z.array(
    z.object({
      campaign_id: z.guid(),
      name: z.string(),
      status: z.string(),
      currency: z.string(),
      channels: z.array(z.object({ channel: z.string(), ...figures })),
      total: z.object(figures),
    }),
  ),
});

export const isoCreated = <Row extends { created_at: Date }>(row: Row) => ({
  ...row,
  created_at: row.created_at.toISOString(),
});
