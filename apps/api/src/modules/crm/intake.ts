// Lead intake (SALE-001, T-105): one path for web forms, API clients, channel gateways and imports
// (each with its `source`). A marketing intake (web form, website or chat, or with campaign/UTM
// data) needs a consent record. With an Idempotency-Key, the key is claimed before the Corteza
// write, so retries and concurrent duplicates create one lead.
// The creator owns a lead that no assignment rule places only when they may read it (T-595): a
// role that enters leads but cannot see them (e.g. `cti_operator`) leaves it in its team.
import type { Access } from '@lavin/authz';
import { inScope, recordIdOf } from '@lavin/crm-adapter';
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { duplicateCandidates } from './duplicates.ts';
import { claimKey, completeKey, releaseKey, requestHash, type KeyScope } from './idempotency.ts';
import { accountVisible, placementAccess, placementFor } from './assignment.ts';
import { recordLeadConsent } from './lead-consent.ts';
import { createFields, toLead } from './lead.ts';
import type { CrmOptions } from './options.ts';
import type { Lead, LeadCreate } from './schema.ts';

const MARKETING_SOURCES = new Set<string>(['website', 'form', 'webchat']);

export const isMarketingIntake = (input: LeadCreate) =>
  MARKETING_SOURCES.has(input.source) ||
  Boolean(input.campaign_id) ||
  Object.values(input.utm ?? {}).some(Boolean);

export async function businessUnitOf(pool: Pool, access: Access, teamId: string | null) {
  if (!teamId) return null;
  const { rows } = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE tenant_id = $1 AND id = $2',
    [access.tenantId, teamId],
  );
  return rows[0]?.business_unit_id ?? null;
}

/** Who created a lead: a user, or the system for a public lead form (T-321). */
export interface CreationContext {
  tenantId: string;
  actor: { type: 'user' | 'system'; id: string };
  correlationId: string;
}

/** Audit row and `lead.created.v1` in one transaction (PII stays out of both). */
export async function recordCreation(pool: Pool, context: CreationContext, created: Lead) {
  const { tenantId, actor, correlationId } = context;
  await transaction(pool, async (tx) => {
    await writeAudit(tx, {
      tenant_id: tenantId,
      actor_type: actor.type,
      actor_id: actor.id,
      action: 'crm.lead.create',
      entity_type: 'lead',
      entity_id: created.id,
      changes: { source: created.source, team_id: created.team_id },
      outcome: 'success',
      correlation_id: correlationId,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: tenantId,
        event_type: 'lead.created.v1',
        schema_version: 1,
        aggregate_type: 'lead',
        aggregate_id: created.id,
        aggregate_version: created.version,
        correlation_id: correlationId,
        actor,
        payload: {
          lead_id: created.id,
          crm_ref: created.crm_ref,
          source: created.source,
          team_id: created.team_id,
          owner_id: created.owner_id,
        },
      }),
    );
  });
}

async function intakeLead(options: CrmOptions, access: Access, input: LeadCreate) {
  const consentId = input.consent
    ? await recordLeadConsent(options.pool, {
        tenantId: access.tenantId,
        granted: input.consent.marketing,
        evidence: input.consent.evidence,
        email: input.email,
        phone: input.phone,
        channel: input.source,
      })
    : undefined;
  const teamId = access.teamIds[0] ?? null;
  const seat = { teamId, businessUnitId: await businessUnitOf(options.pool, access, teamId) };
  const creator = access.userId ?? '';
  const reads =
    creator !== '' &&
    inScope(access, 'crm.lead.view', { tenantId: access.tenantId, ...seat, ownerUserId: creator });
  const owner = { ...seat, ownerUserId: reads ? creator : '' };
  const fields = { ...createFields(input), consent_id: consentId };
  const placement = input.account_id
    ? await placementFor(options.pool, access.tenantId, input.account_id, 'lead')
    : null;
  if (!placement) return options.crm.create(access, 'lead', fields, owner);
  const placed = placementAccess(access.tenantId, 'lead', placement);
  return options.crm.create(placed, 'lead', fields, placement);
}

interface Intake {
  request: FastifyRequest;
  reply: FastifyReply;
  input: LeadCreate;
  key: string | undefined;
}

function keyScope(intake: Intake, key: string): KeyScope {
  const access = intake.request.access as Access;
  const principal = access.userId ?? `service:${intake.request.principal?.subject ?? ''}`;
  return {
    tenantId: access.tenantId,
    principalId: principal,
    key,
    requestHash: requestHash(intake.input),
  };
}

/** The same key and body again: the lead as it is now (200), not a second lead. */
async function replay(options: CrmOptions, intake: Intake, result: Record<string, unknown>) {
  const access = intake.request.access as Access;
  const recordId = recordIdOf(access.tenantId, 'lead', String(result['lead_id']));
  const record = recordId ? await options.crm.get(access, 'lead', recordId) : null;
  if (!record)
    return sendDenied(options.audit, intake.request, intake.reply, {
      status: 404,
      action: 'crm.lead.view',
    });
  return intake.reply.code(200).header('etag', `"${record.revision}"`).send(toLead(access, record));
}

export async function createLead(options: CrmOptions, intake: Intake) {
  const { request, reply, input } = intake;
  const access = request.access as Access;
  if (isMarketingIntake(input) && !input.consent)
    return sendProblem(request, reply, { status: 422, code: 'CONSENT_REQUIRED' });
  if (input.account_id && !(await accountVisible(options.crm, access, input.account_id)))
    return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_ACCOUNT' });
  const scope = intake.key ? keyScope(intake, intake.key) : null;
  const claim = scope ? await claimKey(options.pool, scope) : { kind: 'new' as const };
  if (claim.kind === 'conflict')
    return sendProblem(request, reply, { status: 409, code: claim.code });
  if (claim.kind === 'replay') return replay(options, intake, claim.result);
  const release = async () => (scope ? releaseKey(options.pool, scope) : undefined);
  const record = await intakeLead(options, access, input).catch(async (error: unknown) => {
    await release();
    throw error;
  });
  if (!record) {
    await release();
    return sendDenied(options.audit, request, reply, { status: 403, action: 'crm.lead.create' });
  }
  const created = toLead(access, record);
  created.duplicate_candidates = await duplicateCandidates(options.crm, access, record);
  if (scope) await completeKey(options.pool, scope, { lead_id: created.id });
  const actor = { type: 'user' as const, id: access.userId ?? '' };
  await recordCreation(
    options.pool,
    { tenantId: access.tenantId, actor, correlationId: request.id },
    created,
  );
  return reply.code(201).header('etag', `"${record.revision}"`).send(created);
}
