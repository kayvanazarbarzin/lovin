// Zod request/response shapes of the marketing API (T-320). Text is Persian-normalized at the
// edge; instants are ISO-8601 with offset and stored as UTC; money is a decimal string.
import { botSendSchema } from '@lavin/channel-gateway';
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import type { CampaignRow } from './campaigns.ts';
import { CHANNELS, type TouchpointRow } from './touchpoints.ts';
import { normalizeUtm, UTM_PARTS } from './utm.ts';
import type { WorkspaceRow } from './workspaces.ts';

const name = z.string().trim().min(1).max(200).transform(normalizePersian);
const text = z.string().trim().max(2000).transform(normalizePersian);
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const budget = z
  .strictObject({
    amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .nullable();
const kpis = z
  .array(z.strictObject({ key: z.string().trim().min(1).max(100), target: z.number() }))
  .max(20);
const personas = z.array(z.strictObject({ name, description: text })).max(20);
export const utm = z
  .partialRecord(z.enum(UTM_PARTS), z.string().trim().min(1).max(200))
  .transform(normalizeUtm);
const nonEmpty = (value: object) => Object.keys(value).length > 0;
const periodOk = (value: { starts_at?: Date | undefined; ends_at?: Date | undefined }) =>
  !value.starts_at || !value.ends_at || value.ends_at > value.starts_at;
const period = { message: 'ends_at must be after starts_at', path: ['ends_at'] };

const workspaceFields = {
  name,
  goal: text.default(''),
  market: text.default(''),
  personas: personas.default([]),
  budget: budget.default(null),
  kpis: kpis.default([]),
  starts_at: instant,
  ends_at: instant,
};
export const workspaceCreate = z
  .strictObject({ business_unit_id: z.guid(), ...workspaceFields })
  .refine(periodOk, period);
export const workspacePatch = z
  .strictObject({
    name: name.optional(),
    goal: text.optional(),
    market: text.optional(),
    personas: personas.optional(),
    budget: budget.optional(),
    kpis: kpis.optional(),
    starts_at: instant.optional(),
    ends_at: instant.optional(),
  })
  .refine(nonEmpty, 'empty patch')
  .refine(periodOk, period);

const team = z.guid().nullable();
export const campaignCreate = z
  .strictObject({
    workspace_id: z.guid(),
    name,
    objective: text.default(''),
    team_id: team.default(null),
    budget: budget.default(null),
    kpis: kpis.default([]),
    starts_at: instant,
    ends_at: instant,
  })
  .refine(periodOk, period);
export const campaignPatch = z
  .strictObject({
    name: name.optional(),
    objective: text.optional(),
    team_id: team.optional(),
    budget: budget.optional(),
    kpis: kpis.optional(),
    starts_at: instant.optional(),
    ends_at: instant.optional(),
  })
  .refine(nonEmpty, 'empty patch')
  .refine(periodOk, period);

const touchpointFields = {
  channel: z.enum(CHANNELS),
  channel_account_id: z.guid().nullable(),
  content_draft_id: z.guid().nullable(),
  segment_version_id: z.guid().nullable(),
  // a channel post's target, as in the channel gateway's send request
  chat_id: botSendSchema.shape.chat_id.nullable(),
  scheduled_at: instant.nullable(),
  utm,
};
export const touchpointCreate = z.strictObject({
  channel: touchpointFields.channel,
  channel_account_id: touchpointFields.channel_account_id.default(null),
  content_draft_id: touchpointFields.content_draft_id.default(null),
  segment_version_id: touchpointFields.segment_version_id.default(null),
  chat_id: touchpointFields.chat_id.default(null),
  scheduled_at: touchpointFields.scheduled_at.default(null),
  utm: utm.default({}),
});
export const touchpointPatch = z
  .strictObject({
    channel: touchpointFields.channel.optional(),
    channel_account_id: touchpointFields.channel_account_id.optional(),
    content_draft_id: touchpointFields.content_draft_id.optional(),
    segment_version_id: touchpointFields.segment_version_id.optional(),
    chat_id: touchpointFields.chat_id.optional(),
    scheduled_at: touchpointFields.scheduled_at.optional(),
    utm: utm.optional(),
  })
  .refine(nonEmpty, 'empty patch');

export const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });
export const versionOf = (header: string) => Number(header.replace(/\D/g, ''));

const iso = z.iso.datetime();
const budgetView = z.object({ amount: z.string(), currency: z.string() }).nullable();
const kpiView = z.array(z.object({ key: z.string(), target: z.number() }));
const common = { id: z.guid(), version: z.number().int(), created_at: iso, updated_at: iso };

export const workspaceView = z.object({
  ...common,
  business_unit_id: z.guid(),
  owner_id: z.guid(),
  name: z.string(),
  goal: z.string(),
  market: z.string(),
  personas: z.array(z.object({ name: z.string(), description: z.string() })),
  budget: budgetView,
  kpis: kpiView,
  starts_at: iso,
  ends_at: iso,
});
export const campaignView = z.object({
  ...common,
  workspace_id: z.guid(),
  business_unit_id: z.guid(),
  team_id: z.guid().nullable(),
  owner_id: z.guid(),
  name: z.string(),
  objective: z.string(),
  status: z.string(),
  submitted_by: z.guid().nullable(),
  approved_by: z.guid().nullable(),
  budget: budgetView,
  kpis: kpiView,
  starts_at: iso,
  ends_at: iso,
});
export const touchpointView = z.object({
  ...common,
  campaign_id: z.guid(),
  channel: z.string(),
  channel_account_id: z.guid().nullable(),
  content_draft_id: z.guid().nullable(),
  segment_version_id: z.guid().nullable(),
  chat_id: z.string().nullable(),
  scheduled_at: iso.nullable(),
  status: z.string(),
  started_at: iso.nullable(),
  error: z.string().nullable(),
  utm: z.record(z.string(), z.string()),
});

const stamps = (row: { version: string; created_at: Date; updated_at: Date }) => ({
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
const money = (row: { budget_amount: string | null; currency: string }) =>
  row.budget_amount === null ? null : { amount: row.budget_amount, currency: row.currency };

export const toWorkspaceView = (row: WorkspaceRow) => ({
  ...row,
  ...stamps(row),
  budget: money(row),
  starts_at: row.starts_at.toISOString(),
  ends_at: row.ends_at.toISOString(),
});
export const toCampaignView = (row: CampaignRow) => ({
  ...row,
  ...stamps(row),
  budget: money(row),
  starts_at: row.starts_at.toISOString(),
  ends_at: row.ends_at.toISOString(),
});
export const toTouchpointView = (row: TouchpointRow) => ({
  ...row,
  ...stamps(row),
  scheduled_at: row.scheduled_at?.toISOString() ?? null,
  started_at: row.started_at?.toISOString() ?? null,
});
