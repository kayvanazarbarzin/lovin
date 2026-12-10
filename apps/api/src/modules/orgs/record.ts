// What every /admin/organization write shares (T-348): a tenant-wide caller, refusals, one audit
// row per change and one event in the same transaction. A member or home-unit change is
// `authz.changed.v1` (cached access holds the teams and unit, so scope filters change with it);
// a unit, team or calendar change is `org.changed.v1` for consumers that cache org data.
import { AUTHZ_CHANGED_EVENT, grantsOf } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';

export const ORG_CHANGED_EVENT = 'org.changed.v1';

export type OrgPermission = 'iam.user.read' | 'iam.user.update' | 'admin.settings.change';

export interface Caller {
  tenantId: string;
  actorId: string;
  correlationId: string;
}

export type Refusal = { kind: 'refused'; status: 404 | 409 | 412; code: string };
export const refused = (status: Refusal['status'], code: string): Refusal => ({
  kind: 'refused',
  status,
  code,
});

const UNIQUE_VIOLATION = '23505';

/** A taken name (unique index) is 409 NAME_TAKEN; the transaction has rolled back by then. */
export async function namedWrite<T>(work: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: string }).code === UNIQUE_VIOLATION) return refused(409, 'NAME_TAKEN');
    throw error;
  }
}

export interface Change {
  action: string;
  entity: { type: 'business_unit' | 'team' | 'work_calendar' | 'user_profile'; id: string };
  version?: number;
  changes: Record<string, unknown>;
}

/** The caller when their grant of `permission` is tenant-wide; else an audited 403 and null. */
export async function tenantCaller(
  audit: AuditStore,
  request: FastifyRequest,
  reply: FastifyReply,
  permission: OrgPermission,
): Promise<Caller | null> {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const wide = grantsOf(access, permission)?.some((grant) => grant.length === 0) ?? false;
  if (!wide || !access.userId) {
    await sendDenied(audit, request, reply, { status: 403, action: permission });
    return null;
  }
  return { tenantId: access.tenantId, actorId: access.userId, correlationId: request.id };
}

export const sendRefusal = (request: FastifyRequest, reply: FastifyReply, refusal: Refusal) =>
  sendProblem(request, reply, { status: refusal.status, code: refusal.code });

export async function recordChange(tx: PoolClient, caller: Caller, change: Change) {
  const { entity } = change;
  await writeAudit(tx, {
    tenant_id: caller.tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: change.action,
    entity_type: entity.type,
    entity_id: entity.id,
    changes: change.changes,
    correlation_id: caller.correlationId,
    outcome: 'success',
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.tenantId,
      event_type: entity.type === 'user_profile' ? AUTHZ_CHANGED_EVENT : ORG_CHANGED_EVENT,
      schema_version: 1,
      aggregate_type: entity.type,
      aggregate_id: entity.id,
      aggregate_version: change.version ?? 1,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.actorId },
      payload: {},
    }),
  );
}
