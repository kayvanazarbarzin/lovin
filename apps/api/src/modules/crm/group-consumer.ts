// The customer group worker consumer (T-537): an account's projection changed → its membership of
// every rule group is re-tested; a group was saved → its whole rule membership is recomputed for
// that version and `computed_version` records it. Replays are harmless: a recompute only moves the
// membership to what the rule and the projection say now, and an older group version is skipped.
import { recordIdOf } from '@lavin/crm-adapter';
import type { EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import {
  GROUP_EVENT,
  GROUP_FIELDS,
  liveGroup,
  lockGroups,
  recompute,
  type Actor,
  type GroupRow,
} from './group-store.ts';

const ACCOUNT_EVENT = 'crm.account.changed.v1';

async function ruleGroups(tx: ClientBase, tenantId: string) {
  const { rows } = await tx.query<GroupRow>(
    `SELECT ${GROUP_FIELDS} FROM sale.customer_group
      WHERE tenant_id = $1 AND deleted_at IS NULL AND kind <> 'manual' ORDER BY id`,
    [tenantId],
  );
  return rows;
}

/** The saved group the event names, only while that version is still the current one. */
async function groupVersion(tx: ClientBase, tenantId: string, id: string, version: number) {
  const group = await liveGroup(tx, tenantId, id, true);
  return group?.version === version ? group : null;
}

export function customerGroupConsumer(tenantId: string) {
  const handler: EventHandler = async (event, tx) => {
    if (event.tenant_id !== tenantId) return;
    const actor: Actor = {
      type: 'service',
      id: 'crm-customer-groups',
      correlationId: event.correlation_id,
    };
    await lockGroups(tx, tenantId);
    if (event.event_type === ACCOUNT_EVENT) {
      const recordId = recordIdOf(tenantId, 'account', event.aggregate_id);
      if (!recordId) return;
      for (const group of await ruleGroups(tx, tenantId))
        await recompute(tx, group, { actor, recordId });
      return;
    }
    // Number(): an envelope read straight from evnt.outbox carries the bigint version as text.
    const version = Number(event.aggregate_version);
    const group = await groupVersion(tx, tenantId, event.aggregate_id, version);
    if (!group) return;
    await recompute(tx, group, { actor });
    await tx.query('UPDATE sale.customer_group SET computed_version = $2 WHERE id = $1', [
      group.id,
      group.version,
    ]);
  };
  return {
    consumer: 'crm-customer-groups',
    eventTypes: [ACCOUNT_EVENT, GROUP_EVENT],
    handler,
  };
}
