// Lead intake from a public lead form (T-321, SALE-001): the same Corteza write, idempotency and
// `lead.created.v1` as POST /leads, without a signed-in user. The system acts with one grant
// (create leads in the campaign's business unit); the lead goes to the campaign's owner and team.
// Consent is recorded per address the person gave (email → channel email, phone → sms) with the
// form's consent text as evidence, so later marketing on that channel can rely on it.
import type { Access } from '@lavin/authz';
import { normalizeIranPhone } from '@lavin/i18n';
import type { Pool } from 'pg';
import { recordConsent } from '../consent/index.ts';
import { claimKey, completeKey, releaseKey, requestHash, type KeyScope } from './idempotency.ts';
import { recordCreation } from './intake.ts';
import { createFields, toLead } from './lead.ts';
import type { CrmOptions } from './options.ts';
import type { LeadCreate } from './schema.ts';

export interface FormLead {
  tenantId: string;
  correlationId: string;
  form: { id: string; campaignId: string; consentText: string };
  owner: { businessUnitId: string; teamId: string | null; ownerUserId: string };
  values: Pick<LeadCreate, 'full_name' | 'phone' | 'email' | 'company_name'>;
  /** Whether the person ticked the consent box. */
  consent: boolean;
  utm: Record<string, string>;
  /** Idempotency-Key of the submission, if the page sent one. */
  key: string | undefined;
}

export type FormLeadResult =
  | { kind: 'created' | 'replay' }
  | { kind: 'conflict'; code: 'IDEMPOTENCY_KEY_REUSED' | 'IDEMPOTENCY_IN_PROGRESS' };

function formAccess(input: FormLead): Access {
  const restriction = { scope: 'business_unit' as const, ids: [input.owner.businessUnitId] };
  return {
    tenantId: input.tenantId,
    userId: null,
    teamIds: input.owner.teamId ? [input.owner.teamId] : [],
    grants: { 'crm.lead.create': [[restriction]] },
    redactions: {},
  };
}

/** One consent row per address (none given → one row for the form itself); the first id. */
async function recordFormConsent(pool: Pool, input: FormLead) {
  const evidence = { lead_form_id: input.form.id, consent_text: input.form.consentText };
  const { email, phone } = input.values;
  const addresses = [
    ...(email ? [{ channel: 'email', address: email.trim().toLowerCase() }] : []),
    ...(phone ? [{ channel: 'sms', address: normalizeIranPhone(phone) }] : []),
  ];
  const ids: string[] = [];
  for (const target of addresses.length > 0 ? addresses : [{ channel: 'form', address: null }]) {
    const entry = { tenantId: input.tenantId, purpose: 'marketing' as const, evidence };
    ids.push(await recordConsent(pool, { ...entry, ...target, granted: input.consent }));
  }
  return ids[0];
}

async function createRecord(options: CrmOptions, input: FormLead, access: Access) {
  const lead: LeadCreate = {
    ...input.values,
    source: 'form',
    source_ref: input.form.id,
    campaign_id: input.form.campaignId,
    utm: input.utm,
  };
  const consentId = await recordFormConsent(options.pool, input);
  const fields = { ...createFields(lead), consent_id: consentId };
  const record = await options.crm.create(access, 'lead', fields, input.owner);
  if (!record) throw new Error('lead form grant does not cover its own business unit');
  return record;
}

export async function submitFormLead(
  options: CrmOptions,
  input: FormLead,
): Promise<FormLeadResult> {
  const scope: KeyScope | null = input.key
    ? {
        tenantId: input.tenantId,
        principalId: `lead_form:${input.form.id}`,
        key: input.key,
        requestHash: requestHash([input.values, input.consent, input.utm]),
      }
    : null;
  const claim = scope ? await claimKey(options.pool, scope) : { kind: 'new' as const };
  if (claim.kind === 'conflict') return claim;
  if (claim.kind === 'replay') return { kind: 'replay' };
  const access = formAccess(input);
  const record = await createRecord(options, input, access).catch(async (error: unknown) => {
    if (scope) await releaseKey(options.pool, scope);
    throw error;
  });
  const created = toLead(access, record);
  if (scope) await completeKey(options.pool, scope, { lead_id: created.id });
  const actor = { type: 'system' as const, id: `lead_form:${input.form.id}` };
  await recordCreation(
    options.pool,
    { tenantId: input.tenantId, actor, correlationId: input.correlationId },
    created,
  );
  return { kind: 'created' };
}
