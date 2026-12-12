// Lead ⇄ Corteza record fields. Ids: the Lavin lead id is the reversible UUID of the Corteza record
// (`recordAggregateId`), `crm_ref` the Corteza id. Text input is normalized at this boundary.
import { applyFieldPolicy, type Access } from '@lavin/authz';
import { recordAggregateId, type CrmRecord } from '@lavin/crm-adapter';
import { normalizeIranPhone, normalizePersian } from '@lavin/i18n';
import {
  LEAD_STATUSES,
  SOURCES,
  UTM_PARTS,
  type Lead,
  type LeadCreate,
  type LeadPatch,
} from './schema.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
const uuid = (value: unknown) => {
  const found = text(value);
  return found && UUID.test(found) ? found : null;
};
const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.find((item) => item === value) ?? fallback;
const integer = (value: unknown) => (typeof value === 'number' ? Math.round(value) : null);

const name = (value: string | undefined) => (value ? normalizePersian(value) : undefined);
const phone = (value: string | undefined) => (value ? normalizeIranPhone(value) : undefined);

function utmOf(fields: Record<string, unknown>) {
  const utm: Record<string, string> = {};
  for (const part of UTM_PARTS) {
    const value = text(fields[`utm_${part}`]);
    if (value) utm[part] = value;
  }
  return utm;
}

export function toLead(access: Access, record: CrmRecord): Lead {
  const f = record.fields;
  const lead: Lead = {
    id: recordAggregateId(access.tenantId, 'lead', record.id),
    crm_ref: record.id,
    status: oneOf(LEAD_STATUSES, f['status'], 'new'),
    source: oneOf(SOURCES, f['source'], 'manual'),
    campaign_id: uuid(f['campaign_id']),
    utm: utmOf(f),
    score: Math.min(100, Math.max(0, integer(f['score']) ?? 0)),
    score_override: integer(f['score_override']),
    account_id: uuid(f['account_id']),
    owner_id: uuid(record.ownerUserId),
    team_id: uuid(record.teamId),
    consent_id: uuid(f['consent_id']),
    duplicate_candidates: [],
    version: record.revision,
    created_at: record.createdAt,
  };
  for (const key of ['full_name', 'phone', 'email', 'company_name'] as const) {
    const value = text(f[key]);
    if (value) lead[key] = value;
  }
  return applyFieldPolicy(access, 'crm.contact', lead) as Lead;
}

/** Corteza fields for a new lead; `title` is the display name used by search. */
export function createFields(input: LeadCreate): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    full_name: name(input.full_name),
    company_name: name(input.company_name),
    account_id: input.account_id,
    phone: phone(input.phone),
    email: input.email?.trim().toLowerCase(),
    source: input.source,
    source_ref: input.source_ref,
    campaign_id: input.campaign_id,
    status: 'new',
    score: 0,
  };
  for (const part of UTM_PARTS) fields[`utm_${part}`] = input.utm?.[part];
  fields['title'] =
    fields['full_name'] ?? fields['company_name'] ?? fields['phone'] ?? fields['email'];
  return fields;
}

/** Corteza fields changed by a PATCH (owner_id is ownership, handled by the repository). */
export function patchFields(input: LeadPatch): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.full_name !== undefined) fields['full_name'] = fields['title'] = name(input.full_name);
  if (input.status !== undefined) fields['status'] = input.status;
  if (input.score_override !== undefined) fields['score_override'] = input.score_override;
  if (input.account_id !== undefined) fields['account_id'] = input.account_id;
  return fields;
}
