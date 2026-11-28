// Assign and close a case (T-120). Each runs in one transaction: scoped row lock, version check,
// update, audit row and outbox event. Closing never calls the engine; the `case.closed.v1`
// consumer ends the BPM instance (handlers.ts `finishComplaint`).
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import {
  checkReferences,
  findCase,
  toCaseView,
  type CaseView,
  type ReferenceRefusal,
} from './cases.ts';

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

export type CaseOutcome =
  | { kind: 'done'; case: CaseView }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'closed' }
  | { kind: 'refused'; reason: ReferenceRefusal | 'assignee_not_in_team' };

export async function writeCaseEvent(
  tx: ClientBase,
  actor: Actor,
  event: { type: string; caseId: string; version: number; payload: Record<string, unknown> },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: event.type,
      schema_version: 1,
      aggregate_type: 'case',
      aggregate_id: event.caseId,
      aggregate_version: event.version,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { case_id: event.caseId, ...event.payload },
    }),
  );
}

async function auditCase(
  tx: ClientBase,
  actor: Actor,
  entry: { action: string; caseId: string; changes: Record<string, unknown> },
) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: entry.action,
    entity_type: 'case',
    entity_id: entry.caseId,
    changes: entry.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** An active user of the tenant and, when the case has a team, a member of that team. */
async function canTakeCase(
  tx: ClientBase,
  tenantId: string,
  input: { userId: string; teamId: string | null },
) {
  const { rows } = await tx.query(
    `SELECT 1 FROM orgs.user_profile p
      WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'active'
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM orgs.team_member m WHERE m.team_id = $3 AND m.user_id = p.id))`,
    [input.userId, tenantId, input.teamId],
  );
  return rows.length > 0;
}

export interface AssignInput {
  id: string;
  assigneeId: string;
  expectedVersion: number;
}

export function assignCase(pool: Pool, actor: Actor, input: AssignInput): Promise<CaseOutcome> {
  return transaction(pool, async (tx) => {
    const found = await findCase(tx, actor.access, {
      id: input.id,
      permission: 'support.case.assign',
      lock: true,
    });
    if (!found) return { kind: 'not_found' };
    if (Number(found.version) !== input.expectedVersion) return { kind: 'stale' };
    if (found.status === 'closed') return { kind: 'closed' };
    const allowed = await canTakeCase(tx, actor.access.tenantId, {
      userId: input.assigneeId,
      teamId: found.team_id,
    });
    if (!allowed) return { kind: 'refused', reason: 'assignee_not_in_team' };
    const status =
      found.status === 'new' || found.status === 'reopened' ? 'assigned' : found.status;
    await tx.query(
      'UPDATE care.ticket SET assignee_id = $2, status = $3, version = version + 1 WHERE id = $1',
      [input.id, input.assigneeId, status],
    );
    const version = Number(found.version) + 1;
    const changes = { assignee_id: input.assigneeId, status, version };
    await auditCase(tx, actor, { action: 'support.case.assign', caseId: input.id, changes });
    await writeCaseEvent(tx, actor, {
      type: 'case.assigned.v1',
      caseId: input.id,
      version,
      payload: { assignee_id: input.assigneeId, team_id: found.team_id },
    });
    const view = toCaseView({
      ...found,
      assignee_id: input.assigneeId,
      status,
      version: String(version),
    });
    return { kind: 'done', case: view };
  });
}

export interface CloseInput {
  id: string;
  expectedVersion: number;
  resolution?: string | undefined;
  consentId?: string | undefined;
  recordingId?: string | undefined;
}

async function markClosed(tx: ClientBase, input: CloseInput, consentId: string | null) {
  const { rows } = await tx.query<{ closed_at: Date }>(
    `UPDATE care.ticket SET status = 'closed', closed_at = now(), resolution = $2, recording_id = $3,
       consent_id = $4, version = version + 1 WHERE id = $1 RETURNING closed_at`,
    [input.id, input.resolution ?? null, input.recordingId ?? null, consentId],
  );
  return rows[0]?.closed_at ?? new Date();
}

export function closeCase(pool: Pool, actor: Actor, input: CloseInput): Promise<CaseOutcome> {
  return transaction(pool, async (tx) => {
    const found = await findCase(tx, actor.access, {
      id: input.id,
      permission: 'support.case.close',
      lock: true,
    });
    if (!found) return { kind: 'not_found' };
    if (Number(found.version) !== input.expectedVersion) return { kind: 'stale' };
    if (found.status === 'closed') return { kind: 'closed' };
    const refusal = await checkReferences(tx, actor.access.tenantId, input);
    if (refusal) return { kind: 'refused', reason: refusal };
    const consentId = input.consentId ?? found.consent_id;
    const closedAt = await markClosed(tx, input, consentId);
    const version = Number(found.version) + 1;
    const references = { consent_id: consentId, recording_id: input.recordingId ?? null };
    await auditCase(tx, actor, {
      action: 'support.case.close',
      caseId: input.id,
      changes: { status: 'closed', version, ...references },
    });
    await writeCaseEvent(tx, actor, {
      type: 'case.closed.v1',
      caseId: input.id,
      version,
      payload: { ...references, source: found.source },
    });
    const view = toCaseView({
      ...found,
      ...references,
      status: 'closed',
      resolution: input.resolution ?? null,
      version: String(version),
      closed_at: closedAt,
    });
    return { kind: 'done', case: view };
  });
}
