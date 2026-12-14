// Whether a plugin may see the record an event is about (T-546): the same scope rules as its API
// reads, applied with the plugin's own Access (its role binding and scope from the enable approval).
// Cases go through support's `findCase`. CRM records go through the CRM adapter's `inScope`, with
// the team and owner the event carries (as they were when it happened; the projection may lag
// Corteza); a record's business unit is its team's, as when it was created.
import type { Access } from '@lavin/authz';
import type { PluginEventType } from '@lavin/contracts';
import { inScope, type CrmRecord } from '@lavin/crm-adapter';
import type { ClientBase, Pool } from 'pg';
import { findCase } from '../support/index.ts';

export interface PluginEvent {
  event_type: PluginEventType;
  tenant_id: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

interface Owner {
  teamId: string | null;
  ownerUserId: string | null;
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

type Db = ClientBase | Pool;

function crmOwner(event: PluginEvent): Owner {
  const { payload } = event;
  const owner = event.event_type === 'crm.lead.changed.v1' ? 'owner_user_id' : 'owner_id';
  return { teamId: text(payload['team_id']), ownerUserId: text(payload[owner]) };
}

async function teamUnit(tx: Db, tenantId: string, teamId: string | null) {
  if (!teamId) return null;
  const { rows } = await tx.query<{ business_unit_id: string | null }>(
    'SELECT business_unit_id::text FROM orgs.team WHERE tenant_id = $1 AND id = $2',
    [tenantId, teamId],
  );
  return rows[0]?.business_unit_id ?? null;
}

export async function visibleTo(
  tx: Db,
  access: Access,
  event: PluginEvent,
  permission: string,
): Promise<boolean> {
  if (event.event_type.startsWith('case.')) {
    const input = { id: event.aggregate_id, permission: 'support.case.view' } as const;
    return (await findCase(tx, access, input)) !== undefined;
  }
  const owner = crmOwner(event);
  const record: CrmRecord = {
    id: event.aggregate_id,
    revision: 0,
    tenantId: event.tenant_id,
    businessUnitId: await teamUnit(tx, event.tenant_id, owner.teamId),
    ...owner,
    fields: {},
    createdAt: '',
    updatedAt: null,
    deletedAt: null,
  };
  return inScope(access, permission, record);
}
