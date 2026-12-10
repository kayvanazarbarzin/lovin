// What every iam write shares (T-346, T-347), inside the caller's transaction: the caller, refusals,
// one audit row per change and `authz.changed.v1`, which drops cached access and lets the Keycloak
// consumer keep the admin realm roles in step.
import { AUTHZ_CHANGED_EVENT, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { PoolClient } from 'pg';
import { writeAudit } from '../audit/index.ts';

export interface Caller {
  access: Access;
  actorId: string;
  correlationId: string;
}

export type Refusal = {
  kind: 'refused';
  status: 403 | 404 | 409 | 412 | 422 | 503;
  code: string;
};

export const refused = (status: Refusal['status'], code: string): Refusal => ({
  kind: 'refused',
  status,
  code,
});

export interface Entity {
  type: 'user_profile' | 'group_role_mapping';
  id: string | null;
}

export async function auditIam(
  tx: PoolClient,
  caller: Caller,
  row: { action: string; entity: Entity; changes: Record<string, unknown> },
) {
  await writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: row.action,
    entity_type: row.entity.type,
    entity_id: row.entity.id,
    changes: row.changes,
    correlation_id: caller.correlationId,
    outcome: 'success',
  });
}

/** `aggregate.type`: `role_binding` (a user's direct set), `user_profile`, `group_role_mapping`. */
export async function authzChanged(
  tx: PoolClient,
  caller: Caller,
  aggregate: { type: string; id: string; version?: number },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.access.tenantId,
      event_type: AUTHZ_CHANGED_EVENT,
      schema_version: 1,
      aggregate_type: aggregate.type,
      aggregate_id: aggregate.id,
      aggregate_version: aggregate.version ?? 1,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.actorId },
      payload: {},
    }),
  );
}
