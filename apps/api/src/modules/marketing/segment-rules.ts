// Segment rules (PRD MKT-003, T-322): the definition stored with a segment version and its compiler
// to one parameterized SQL condition over a CRM contact row `r` (`sale.crm_record`). Field names,
// operators and activity sources map to SQL written here; every value a user typed becomes a
// parameter, so no rule value can change the statement.
import type { SqlFragment } from '@lavin/authz';
import { normalizeIranPhone, normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

export const SEGMENT_CHANNELS = ['email', 'bale', 'telegram', 'rubika'] as const;
export type SegmentChannel = (typeof SEGMENT_CHANNELS)[number];

const FIELD_SQL = {
  name: "r.fields->>'title'",
  phone: "r.fields->>'phone'",
  email: "r.fields->>'email'",
  account_id: "r.fields->>'account_id'",
  team_id: 'r.team_id::text',
  owner_id: 'r.owner_user_id::text',
} as const;

/** Where a contact's activity of each kind lives and when it happened. */
const ACTIVITY_SQL = {
  message: {
    from: `chnl.message m JOIN chnl.conversation v ON v.id = m.conversation_id
           JOIN cust.identity i ON i.id = v.identity_id`,
    where: 'i.tenant_id = r.tenant_id AND i.crm_contact_id = r.record_id',
    at: 'm.created_at',
  },
  call: {
    from: 'call.call c JOIN cust.identity i ON i.id = c.identity_id',
    where: 'i.tenant_id = r.tenant_id AND i.crm_contact_id = r.record_id',
    at: 'c.started_at',
  },
  case: {
    from: 'care.ticket t',
    where: 't.tenant_id = r.tenant_id AND t.crm_contact_id = r.record_id',
    at: 't.created_at',
  },
  deal: {
    from: 'sale.crm_record d',
    where: `d.tenant_id = r.tenant_id AND d.entity = 'deal' AND NOT d.deleted
            AND d.fields->>'contact_id' = r.record_id`,
    at: 'd.changed_at',
  },
} as const;

const CONSENT_STATE_SQL = { granted: 'IS TRUE', opted_out: 'IS FALSE', none: 'IS NULL' } as const;

const value = z.string().trim().min(1).max(200).transform(normalizePersian);
const instant = z.iso.datetime({ offset: true });
const period = z.union([
  z.strictObject({ last_days: z.int().min(1).max(3650) }),
  z
    .strictObject({ from: instant, to: instant })
    .refine((range) => Date.parse(range.from) < Date.parse(range.to), {
      message: 'from must be before to',
      path: ['to'],
    }),
]);
type Period = z.infer<typeof period>;

const VALUE_FREE = ['is_set', 'is_not_set'];
const fieldRule = z
  .strictObject({
    kind: z.literal('field'),
    field: z.enum(['name', 'phone', 'email', 'account_id', 'team_id', 'owner_id']),
    op: z.enum(['eq', 'neq', 'contains', 'starts_with', 'is_set', 'is_not_set']),
    value: value.optional(),
  })
  .refine((rule) => VALUE_FREE.includes(rule.op) === (rule.value === undefined), {
    message: 'value is required by this operator and not allowed otherwise',
    path: ['value'],
  });
const activityRule = z.strictObject({
  kind: z.literal('activity'),
  source: z.enum(['message', 'call', 'case', 'deal']),
  presence: z.enum(['any', 'none']),
  period,
});
const consentRule = z.strictObject({
  kind: z.literal('consent'),
  channel: z.enum(SEGMENT_CHANNELS),
  state: z.enum(['granted', 'opted_out', 'none']),
});
const changedRule = z.strictObject({ kind: z.literal('changed'), period });

export const ruleSchema = z.discriminatedUnion('kind', [
  fieldRule,
  activityRule,
  consentRule,
  changedRule,
]);
export const definitionSchema = z.strictObject({
  match: z.enum(['all', 'any']).default('all'),
  rules: z.array(ruleSchema).max(20).default([]),
});
export type SegmentDefinition = z.infer<typeof definitionSchema>;
type Rule = z.infer<typeof ruleSchema>;

interface Parameters {
  values: unknown[];
  /** Appends a value and returns its placeholder. */
  add: (value: unknown) => string;
}

function parameterList(first: number): Parameters {
  const values: unknown[] = [];
  return {
    values,
    add: (value) => {
      values.push(value);
      return `$${first + values.length - 1}`;
    },
  };
}

function periodSql(parameters: Parameters, at: string, range: Period) {
  if ('last_days' in range)
    return `${at} > now() - make_interval(days => ${parameters.add(range.last_days)})`;
  const from = parameters.add(range.from);
  return `${at} >= ${from}::timestamptz AND ${at} < ${parameters.add(range.to)}::timestamptz`;
}

function fieldSql(parameters: Parameters, rule: Extract<Rule, { kind: 'field' }>) {
  const column = FIELD_SQL[rule.field];
  if (rule.op === 'is_set') return `coalesce(${column}, '') <> ''`;
  if (rule.op === 'is_not_set') return `coalesce(${column}, '') = ''`;
  const exact = rule.op === 'eq' || rule.op === 'neq';
  const typed = rule.value ?? '';
  const text = rule.field === 'phone' && exact ? normalizeIranPhone(typed) : typed;
  const given = parameters.add(text.toLowerCase());
  const lowered = `lower(${column})`;
  if (rule.op === 'eq') return `${lowered} = ${given}`;
  if (rule.op === 'neq') return `${lowered} IS DISTINCT FROM ${given}`;
  if (rule.op === 'contains') return `strpos(${lowered}, ${given}) > 0`;
  return `starts_with(${lowered}, ${given})`;
}

/** The newest marketing consent of the contact (or, on email, of its CRM email) on the channel. */
function consentSql(parameters: Parameters, rule: Extract<Rule, { kind: 'consent' }>) {
  const channel = parameters.add(rule.channel);
  return `(SELECT k.granted FROM cust.consent k
            WHERE k.tenant_id = r.tenant_id AND k.purpose = 'marketing' AND k.channel = ${channel}
              AND (k.crm_contact_id = r.record_id
                   OR (k.channel = 'email' AND k.address = lower(trim(r.fields->>'email'))))
            ORDER BY k.recorded_at DESC, k.id DESC LIMIT 1) ${CONSENT_STATE_SQL[rule.state]}`;
}

function activitySql(parameters: Parameters, rule: Extract<Rule, { kind: 'activity' }>) {
  const source = ACTIVITY_SQL[rule.source];
  const when = periodSql(parameters, source.at, rule.period);
  const exists = `EXISTS (SELECT 1 FROM ${source.from} WHERE ${source.where} AND ${when})`;
  return rule.presence === 'any' ? exists : `NOT ${exists}`;
}

function ruleSql(parameters: Parameters, rule: Rule) {
  if (rule.kind === 'field') return fieldSql(parameters, rule);
  if (rule.kind === 'consent') return consentSql(parameters, rule);
  if (rule.kind === 'activity') return activitySql(parameters, rule);
  return periodSql(parameters, 'r.changed_at', rule.period);
}

/** The definition as one condition on `r`; its parameters are numbered from `first`. */
export function compileRules(definition: SegmentDefinition, first: number): SqlFragment {
  if (definition.rules.length === 0) return { text: 'TRUE', values: [] };
  const parameters = parameterList(first);
  const parts = definition.rules.map((rule) => `(${ruleSql(parameters, rule)})`);
  const joiner = definition.match === 'all' ? ' AND ' : ' OR ';
  return { text: `(${parts.join(joiner)})`, values: parameters.values };
}
