// Audit row + `cti.connection.changed.v1` for every PBX connection change, in the caller's
// transaction. Only identifiers, version numbers and states go in: never AMI accounts.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const CONNECTION_CHANGED_EVENT = 'cti.connection.changed.v1';

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

export type Change = 'version_added' | 'activated' | 'test_failed' | 'enabled' | 'disabled';
/** Audit keeps only allow-listed status values (audit/redact.ts). */
const STATUS: Record<Change, string> = {
  version_added: 'pending',
  activated: 'active',
  test_failed: 'failed',
  enabled: 'active',
  disabled: 'disabled',
};

interface ChangeInput {
  connection: { id: string; tenant_id: string };
  version: number;
  change: Change;
  from?: number;
}

function changedEvent(actor: Actor, input: ChangeInput) {
  const { connection, version, change } = input;
  return createEvent({
    tenant_id: connection.tenant_id,
    event_type: CONNECTION_CHANGED_EVENT,
    schema_version: 1,
    aggregate_type: 'pbx_connection',
    aggregate_id: connection.id,
    aggregate_version: version,
    correlation_id: actor.correlationId,
    actor: { type: 'user', id: actor.actorId },
    payload: {
      connection_id: connection.id,
      change,
      version,
      ...(input.from === undefined ? {} : { from: input.from }),
    },
  });
}

export async function recordChange(tx: ClientBase, actor: Actor, input: ChangeInput) {
  const { connection, version, change } = input;
  await writeAudit(tx, {
    tenant_id: connection.tenant_id,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'cti.connection.configure',
    entity_type: 'cti.connection',
    entity_id: connection.id,
    changes: {
      ...(input.from === undefined ? {} : { before: { version: input.from } }),
      after: { version, status: STATUS[change] },
    },
    outcome: change === 'test_failed' ? 'error' : 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(tx, changedEvent(actor, input));
}
