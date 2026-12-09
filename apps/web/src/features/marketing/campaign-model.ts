// Marketing workspaces and campaigns as the /marketing pages use them (T-326 over the T-320…T-325
// API): record shapes, form text → API body, a Jalali day plus a clock time → UTC instant, and the
// decisions each campaign stage offers. The API still validates and decides every step.
import { fromJalali, jalaliOf, TEHRAN } from '@lavin/i18n';
import { FIELD_NAMES, type FieldName } from './lead-form-model.ts';

export const CHANNELS = [
  'bale',
  'rubika',
  'telegram',
  'email',
  'sms',
  'instagram',
  'website',
  'manual',
] as const;
export type Channel = (typeof CHANNELS)[number];
export const UTM_PARTS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export type UtmPart = (typeof UTM_PARTS)[number];

type Money = { amount: string; currency: string } | null;

export interface Workspace {
  id: string;
  business_unit_id: string;
  owner_id: string;
  name: string;
  goal: string;
  market: string;
  budget: Money;
  starts_at: string;
  ends_at: string;
  version: number;
}

export interface Campaign {
  id: string;
  workspace_id: string;
  business_unit_id: string;
  owner_id: string;
  name: string;
  objective: string;
  status: string;
  submitted_by: string | null;
  approved_by: string | null;
  budget: Money;
  starts_at: string;
  ends_at: string;
  version: number;
}

export interface Touchpoint {
  id: string;
  channel: string;
  channel_account_id: string | null;
  content_draft_id: string | null;
  segment_version_id: string | null;
  chat_id: string | null;
  scheduled_at: string | null;
  status: string;
  error: string | null;
  utm: Record<string, string>;
  version: number;
}

export interface ShortLink {
  id: string;
  touchpoint_id: string;
  code: string;
  url: string;
  target_url: string;
  clicks: number;
  bot_clicks: number;
}

export interface LeadForm {
  id: string;
  code: string;
  title: string;
  fields: { name: string; required: boolean }[];
  consent_text: string;
  status: string;
}

export interface Segment {
  id: string;
  name: string;
  channel: string;
  current_version: number;
  segment_version_id: string;
}

export interface AudiencePreview {
  matched: number;
  allowed: number;
  suppressed: { no_consent: number; opted_out: number; no_address: number; frequency_cap: number };
  sample: { id: string; crm_ref: string; name?: string; phone?: string; email?: string }[];
}

export interface CampaignStep {
  step: string;
  outcome: string;
  reason: string | null;
  actor_id: string | null;
  created_at: string;
}

/** A campaign's card still awaiting a decision, with the columns its stage may move to. */
export interface DecisionCard {
  id: string;
  title: string;
  version: number;
  choices: { outcome: string; columnId: string }[];
}

export type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AMOUNT = /^\d{1,16}$/u;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/u;

/** The Jalali day of `day` (any instant of it, as the date picker gives) at `time` in Tehran. */
export function atTime(day: string, time: string): string | null {
  const clock = TIME.exec(time.trim());
  const instant = new Date(day);
  if (!clock || Number.isNaN(instant.getTime())) return null;
  const { year, month, day: date } = jalaliOf(instant, TEHRAN);
  const at = { year, month, day: date, hour: Number(clock[1]), minute: Number(clock[2]) };
  return fromJalali(at, TEHRAN).toISOString();
}

export interface PeriodForm {
  name: string;
  starts_at: string;
  ends_at: string;
  budget: string;
}

/** Name, period (end after start) and an optional whole-rial budget. */
function periodFields(form: PeriodForm) {
  const name = form.name.trim();
  const budget = form.budget.trim();
  const [starts, ends] = [new Date(form.starts_at), new Date(form.ends_at)];
  if (!name || name.length > 200 || (budget && !AMOUNT.test(budget))) return null;
  if (Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime()) || ends <= starts) return null;
  return {
    name,
    starts_at: starts.toISOString(),
    ends_at: ends.toISOString(),
    budget: budget ? { amount: budget, currency: 'IRR' } : null,
  };
}

export interface WorkspaceForm extends PeriodForm {
  business_unit_id: string;
  goal: string;
  market: string;
}

export function workspaceBody(form: WorkspaceForm): Result<Record<string, unknown>> {
  const fields = periodFields(form);
  if (!fields || !UUID.test(form.business_unit_id)) return invalid;
  const text = { goal: form.goal.trim(), market: form.market.trim() };
  return { ok: true, value: { business_unit_id: form.business_unit_id, ...fields, ...text } };
}

export interface CampaignForm extends PeriodForm {
  workspace_id: string;
  objective: string;
}

export function campaignBody(form: CampaignForm): Result<Record<string, unknown>> {
  const fields = periodFields(form);
  if (!fields || !UUID.test(form.workspace_id)) return invalid;
  const objective = form.objective.trim();
  return { ok: true, value: { workspace_id: form.workspace_id, ...fields, objective } };
}

export type TouchpointForm = {
  channel: string;
  channel_account_id: string;
  content_draft_id: string;
  segment_version_id: string;
  chat_id: string;
  day: string;
  time: string;
} & Record<`utm_${UtmPart}`, string>;

const optionalId = (value: string) => (UUID.test(value) ? value : null);

export function touchpointBody(form: TouchpointForm): Result<Record<string, unknown>> {
  if (!CHANNELS.includes(form.channel as Channel)) return invalid;
  const scheduled = form.day ? atTime(form.day, form.time || '00:00') : null;
  if (form.day && !scheduled) return invalid;
  const utm: Partial<Record<UtmPart, string>> = {};
  for (const part of UTM_PARTS) {
    const value = form[`utm_${part}`].trim();
    if (value) utm[part] = value;
  }
  return {
    ok: true,
    value: {
      channel: form.channel,
      channel_account_id: optionalId(form.channel_account_id),
      content_draft_id: optionalId(form.content_draft_id),
      segment_version_id: optionalId(form.segment_version_id),
      chat_id: form.chat_id.trim() || null,
      scheduled_at: scheduled,
      utm,
    },
  };
}

export interface LeadFormForm {
  title: string;
  consent_text: string;
  fields: Partial<Record<FieldName, 'off' | 'optional' | 'required'>>;
}

export function leadFormBody(form: LeadFormForm): Result<Record<string, unknown>> {
  const fields = FIELD_NAMES.filter((name) => (form.fields[name] ?? 'off') !== 'off').map(
    (name) => ({ name, required: form.fields[name] === 'required' }),
  );
  const [title, consent] = [form.title.trim(), form.consent_text.trim()];
  if (!title || !consent || fields.length === 0) return invalid;
  return { ok: true, value: { title, consent_text: consent, fields } };
}

/** Outcomes a person may choose at each stage (BPM-CAMPAIGN-01); timers do the rest. */
export const DECISIONS: Readonly<Record<string, readonly string[]>> = {
  in_review: ['reviewed', 'changes_requested'],
  in_approval: ['approved', 'changes_requested', 'rejected'],
  changes_requested: ['resubmitted', 'withdrawn'],
  scheduled: ['started', 'cancelled'],
  running: ['completed', 'cancelled'],
};
const REASONED = new Set(['changes_requested', 'rejected', 'cancelled']);
export const needsReason = (outcome: string) => REASONED.has(outcome);
/** A draft or rejected campaign may be sent (again) for approval. */
export const canSubmit = (status: string) => status === 'draft' || status === 'rejected';

interface BoardColumn {
  id: string;
  outcome: string | null;
  tasks: { id: string; title: string; version: number; related?: { type: string; id: string } }[];
}

/** The campaign's open cards on the marketing board and the columns its stage offers. */
export function decisionCards(
  columns: BoardColumn[],
  campaign: { id: string; status: string },
): DecisionCard[] {
  const offered = DECISIONS[campaign.status] ?? [];
  const choices = offered.flatMap((outcome) => {
    const column = columns.find((item) => item.outcome === outcome);
    return column ? [{ outcome, columnId: column.id }] : [];
  });
  return columns
    .filter((column) => column.outcome === null)
    .flatMap((column) => column.tasks)
    .filter(
      (task) => task.related?.type === 'marketing_campaign' && task.related.id === campaign.id,
    )
    .map((task) => ({ id: task.id, title: task.title, version: task.version, choices }));
}
