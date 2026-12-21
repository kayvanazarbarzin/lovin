// Deal creation and stage moves (SALE-005). A deal pins the published pipeline version; a move is
// guarded by that version and refusals are audited with their reason. An accepted move writes the
// audit row and `deal.stage_changed.v1` (plus `deal.won.v1` / `deal.lost.v1`) right after the
// Corteza write; `aggregate_version` is the Corteza revision, so consecutive moves increase.
import type { Access } from '@lavin/authz';
import {
  CrmConflictError,
  inScope,
  recordAggregateId,
  recordIdOf,
  type CrmEntity,
  type CrmRecord,
} from '@lavin/crm-adapter';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pipeline } from '@lavin/settings';
import type { FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import {
  checkTransition,
  newDealFields,
  pipelinesAt,
  type dealCreate,
  type Refusal,
} from './deals.ts';
import { businessUnitOf } from './intake.ts';
import { placementAccess, placementFor } from './assignment.ts';
import type { CrmOptions } from './options.ts';

export interface Move {
  id: string;
  to: string;
  expectedVersion: number;
  lostReason?: string | undefined;
  note?: string | undefined;
}

export type MoveOutcome =
  | { kind: 'done'; deal: CrmRecord }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'refused'; reason: Refusal };

function actorOf(request: FastifyRequest) {
  const access = request.access as Access;
  const service = request.principal?.kind === 'service';
  return {
    type: service ? ('service' as const) : ('user' as const),
    id: (service ? request.principal?.clientId : access.userId) ?? '',
  };
}

function audit(
  tx: Pool | PoolClient,
  request: FastifyRequest,
  entry: {
    action?: string;
    id: string;
    outcome: 'success' | 'denied';
    changes: Record<string, unknown>;
  },
) {
  const actor = actorOf(request);
  return writeAudit(tx, {
    tenant_id: (request.access as Access).tenantId,
    actor_type: actor.type,
    actor_id: actor.id,
    action: entry.action ?? 'crm.deal.transition',
    entity_type: 'deal',
    entity_id: entry.id,
    changes: entry.changes,
    outcome: entry.outcome,
    correlation_id: request.id,
  });
}

function recordMove(
  pool: Pool,
  request: FastifyRequest,
  moved: { id: string; deal: CrmRecord; from: string; pipeline: Pipeline },
) {
  const { deal, from, pipeline } = moved;
  const to = String(deal.fields['stage']);
  const stage = pipeline.stages.find((item) => item.id === to);
  const payload = {
    deal_id: moved.id,
    from,
    to,
    probability: stage?.probability ?? null,
    pipeline_key: pipeline.key,
    pipeline_version: deal.fields['pipeline_version'],
    // T-546: who may see the deal at this moment, for the plugin event scope check
    team_id: deal.teamId,
    owner_id: deal.ownerUserId,
  };
  const event = (event_type: string) =>
    createEvent({
      tenant_id: (request.access as Access).tenantId,
      event_type,
      schema_version: 1,
      aggregate_type: 'deal',
      aggregate_id: moved.id,
      aggregate_version: deal.revision,
      correlation_id: request.id,
      actor: actorOf(request),
      payload,
    });
  return transaction(pool, async (tx) => {
    await audit(tx, request, {
      id: moved.id,
      outcome: 'success',
      changes: { from_stage: from, to_stage: to, version: deal.revision },
    });
    await writeOutbox(tx, event('deal.stage_changed.v1'));
    if (stage?.outcome) await writeOutbox(tx, event(`deal.${stage.outcome}.v1`));
  });
}

/** The lead a new deal names must be a live one the creator may view (else unknown, not leaked). */
async function leadVisible(options: CrmOptions, access: Access, leadId: string) {
  const recordId = recordIdOf(access.tenantId, 'lead', leadId);
  return recordId !== null && (await options.crm.get(access, 'lead', recordId)) !== null;
}

const LINKS = { contact_id: 'contact', account_id: 'account' } as const;

/**
 * The first contact or account a new or edited deal links that the caller cannot see, as its
 * problem code (T-541 edit, T-577 create); missing and hidden answer alike.
 */
export async function unknownLink(
  options: CrmOptions,
  access: Access,
  input: { contact_id?: string | null | undefined; account_id?: string | null | undefined },
) {
  for (const [field, entity] of Object.entries(LINKS) as [keyof typeof LINKS, CrmEntity][]) {
    const id = input[field];
    if (!id) continue;
    const recordId = recordIdOf(access.tenantId, entity, id);
    const found = recordId ? await options.crm.get(access, entity, recordId) : null;
    if (!found) return entity === 'contact' ? 'UNKNOWN_CONTACT' : 'UNKNOWN_ACCOUNT';
  }
  return null;
}

/**
 * A new deal on the first stage of the published version; a 422 problem code for a lead, contact,
 * account or pipeline it may not name (checked before any write); null when out of the create scope.
 */
export async function createDeal(
  options: CrmOptions,
  request: FastifyRequest,
  input: z.infer<typeof dealCreate>,
) {
  const access = request.access as Access;
  if (input.lead_id && !(await leadVisible(options, access, input.lead_id)))
    return 'UNKNOWN_LEAD' as const;
  const link = await unknownLink(options, access, input);
  if (link) return link;
  const published = await pipelinesAt(options.pool, access.tenantId);
  const pipeline = published?.pipelines.find((item) => item.key === input.pipeline_key);
  if (!published || !pipeline) return 'UNKNOWN_PIPELINE' as const;
  const teamId = access.teamIds[0] ?? null;
  const owner = {
    teamId,
    ownerUserId: access.userId ?? '',
    businessUnitId: await businessUnitOf(options.pool, access, teamId),
  };
  const fields = newDealFields(input, { pipeline, version: published.version });
  const placement = input.account_id
    ? await placementFor(options.pool, access.tenantId, input.account_id, 'deal')
    : null;
  const creator = placement ? placementAccess(access.tenantId, 'deal', placement) : access;
  const record = await options.crm.create(creator, 'deal', fields, placement ?? owner);
  if (!record) return null;
  await audit(options.pool, request, {
    action: 'crm.deal.create',
    id: recordAggregateId(access.tenantId, 'deal', record.id),
    outcome: 'success',
    changes: { pipeline_key: pipeline.key, pipeline_version: published.version },
  });
  return record;
}

export async function moveDeal(
  options: CrmOptions,
  request: FastifyRequest,
  move: Move,
): Promise<MoveOutcome> {
  const access = request.access as Access;
  const recordId = recordIdOf(access.tenantId, 'deal', move.id);
  const record = recordId ? await options.crm.get(access, 'deal', recordId) : null;
  if (!record || !inScope(access, 'crm.deal.transition', record)) return { kind: 'not_found' };
  // The guard must judge the stage the write will replace; the update re-checks under the lock.
  if (record.revision !== move.expectedVersion) return { kind: 'stale' };
  const from = String(record.fields['stage'] ?? '');
  const pinned = await pipelinesAt(
    options.pool,
    access.tenantId,
    Number(record.fields['pipeline_version']),
  );
  const pipeline = pinned?.pipelines.find((item) => item.key === record.fields['pipeline_key']);
  const reason = pipeline ? checkTransition(pipeline, from, move) : 'pipeline_missing';
  if (reason || !pipeline) {
    await audit(options.pool, request, {
      id: move.id,
      outcome: 'denied',
      changes: { from_stage: from, to_stage: move.to, refusal: reason },
    });
    return { kind: 'refused', reason: reason ?? 'pipeline_missing' };
  }
  const fields = { stage: move.to, lost_reason: move.lostReason, stage_note: move.note };
  const deal = await options.crm
    .update(access, 'deal', record.id, { fields, revision: move.expectedVersion })
    .catch((error: unknown) => {
      if (error instanceof CrmConflictError) return 'stale' as const;
      throw error;
    });
  if (deal === 'stale') return { kind: 'stale' };
  if (!deal) return { kind: 'not_found' };
  await recordMove(options.pool, request, { id: move.id, deal, from, pipeline });
  return { kind: 'done', deal };
}
