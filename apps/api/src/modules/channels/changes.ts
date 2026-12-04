// Audit row + `channel.account.changed.v1` for every account change, in the caller's transaction.
// Only identifiers, version numbers and states go in: never credentials or fingerprints.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const ACCOUNT_CHANGED_EVENT = 'channel.account.changed.v1';

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

export type Change = 'version_added' | 'activated' | 'test_failed' | 'rolled_back';
/** Audit keeps only allow-listed values (audit/redact.ts): the change is told by version states. */
const STATUS: Record<Change, string> = {
  version_added: 'pending',
  activated: 'active',
  test_failed: 'failed',
  rolled_back: 'rolled_back',
};

interface ChangeInput {
  account: { id: string; tenant_id: string; provider: string };
  version: number;
  change: Change;
  from?: number;
}

function changedEvent(actor: Actor, input: ChangeInput) {
  const { account, version, change } = input;
  return createEvent({
    tenant_id: account.tenant_id,
    event_type: ACCOUNT_CHANGED_EVENT,
    schema_version: 1,
    aggregate_type: 'channel_account',
    aggregate_id: account.id,
    aggregate_version: version,
    correlation_id: actor.correlationId,
    actor: { type: 'user', id: actor.actorId },
    payload: {
      account_id: account.id,
      provider: account.provider,
      change,
      version,
      ...(input.from === undefined ? {} : { from: input.from }),
    },
  });
}

export async function recordChange(tx: ClientBase, actor: Actor, input: ChangeInput) {
  const { account, version, change } = input;
  await writeAudit(tx, {
    tenant_id: account.tenant_id,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'channels.account.configure',
    entity_type: 'channels.account',
    entity_id: account.id,
    changes: {
      ...(input.from === undefined ? {} : { before: { version: input.from } }),
      after: { version, status: STATUS[change] },
    },
    outcome: change === 'test_failed' ? 'error' : 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(tx, changedEvent(actor, input));
}
