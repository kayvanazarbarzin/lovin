// What enabling and disabling a plugin writes (T-545, ADR-012 §2 "API in"), inside the caller's
// transaction: through iam, the service role holding exactly the approved permissions and the one
// binding of the plugin's client id (setServiceGrant); here, the tenant switch, an audit row and
// `plugin.enabled.v1` / `plugin.disabled.v1` plus `authz.changed.v1`, which drops cached access so a
// disabled plugin's next call is refused.
import { AUTHZ_CHANGED_EVENT, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { PoolClient } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { removeServiceGrant, setServiceGrant } from '../iam/index.ts';
import type { InstalledPlugin } from './registry.ts';
import type { EnableInput } from './schema.ts';

export const PLUGIN_ENABLED_EVENT = 'plugin.enabled.v1';
export const PLUGIN_DISABLED_EVENT = 'plugin.disabled.v1';
const AGGREGATE = 'plugin_tenant';

export interface Caller {
  access: Access;
  actorId: string;
  correlationId: string;
}

export const pluginClientId = (pluginId: string, tenantId: string) =>
  `plugin.${pluginId}.${tenantId}`;

interface Switch {
  id: string;
  version: number;
}

export async function audit(
  tx: PoolClient,
  caller: Caller,
  row: { action: string; pluginId: string; changes: Record<string, unknown> },
) {
  await writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: row.action,
    entity_type: 'plugin',
    entity_id: row.pluginId,
    changes: row.changes,
    correlation_id: caller.correlationId,
    outcome: 'success',
  });
}

async function publish(
  tx: PoolClient,
  caller: Caller,
  input: { type: string; row: Switch; payload: Record<string, unknown> },
) {
  for (const eventType of [input.type, AUTHZ_CHANGED_EVENT])
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: caller.access.tenantId,
        event_type: eventType,
        schema_version: 1,
        aggregate_type: AGGREGATE,
        aggregate_id: input.row.id,
        aggregate_version: input.row.version,
        correlation_id: caller.correlationId,
        actor: { type: 'user', id: caller.actorId },
        payload: eventType === AUTHZ_CHANGED_EVENT ? {} : input.payload,
      }),
    );
}

interface SwitchInput {
  plugin: InstalledPlugin;
  grant: EnableInput;
  clientId: string;
  roleId: string;
  requestedBy: string;
}

async function saveSwitch(tx: PoolClient, caller: Caller, input: SwitchInput) {
  const { plugin, grant } = input;
  const { rows } = await tx.query<Switch>(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, scope_id, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, true, $3, $4, $5::auth.scope_type, $6, $7, $8, $9, $10, $10)
     ON CONFLICT (tenant_id, plugin_id) DO UPDATE SET enabled = true,
       plugin_version = EXCLUDED.plugin_version, permissions = EXCLUDED.permissions,
       scope_type = EXCLUDED.scope_type, scope_id = EXCLUDED.scope_id, role_id = EXCLUDED.role_id,
       requested_by = EXCLUDED.requested_by, approved_by = EXCLUDED.approved_by,
       changed_by = EXCLUDED.changed_by, changed_at = now(), version = conf.plugin_tenant.version + 1
     RETURNING id, version`,
    [
      caller.access.tenantId,
      plugin.id,
      plugin.version,
      grant.permissions,
      grant.scope_type,
      grant.scope_id,
      input.clientId,
      input.roleId,
      input.requestedBy,
      caller.actorId,
    ],
  );
  return rows[0] as Switch;
}

export async function grantPlugin(
  tx: PoolClient,
  caller: Caller,
  input: { plugin: InstalledPlugin; grant: EnableInput; requestedBy: string },
) {
  const { plugin, grant } = input;
  const tenantId = caller.access.tenantId;
  const clientId = pluginClientId(plugin.id, tenantId);
  const roleId = await setServiceGrant(tx, {
    tenantId,
    clientId,
    name: `plugin.${plugin.id}`,
    displayName: plugin.name,
    ...grant,
    grantedBy: caller.actorId,
  });
  const row = await saveSwitch(tx, caller, { ...input, clientId, roleId });
  const payload = {
    plugin_id: plugin.id,
    plugin_version: plugin.version,
    client_id: clientId,
    ...grant,
  };
  await publish(tx, caller, { type: PLUGIN_ENABLED_EVENT, row, payload });
  return clientId;
}

/** null when the plugin is not enabled for the tenant. */
export async function revokePlugin(tx: PoolClient, caller: Caller, pluginId: string) {
  const tenantId = caller.access.tenantId;
  const { rows } = await tx.query<Switch & { client_id: string; role_id: string }>(
    `SELECT id, version, client_id, role_id FROM conf.plugin_tenant
      WHERE tenant_id = $1 AND plugin_id = $2 AND enabled FOR UPDATE`,
    [tenantId, pluginId],
  );
  const current = rows[0];
  if (!current) return null;
  // The switch lets go of the role first (foreign key), then iam removes binding and role.
  const updated = await tx.query<Switch>(
    `UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL, changed_by = $3,
            changed_at = now(), version = version + 1
      WHERE tenant_id = $1 AND plugin_id = $2 RETURNING id, version`,
    [tenantId, pluginId, caller.actorId],
  );
  const { client_id: clientId, role_id: roleId } = current;
  await removeServiceGrant(tx, { tenantId, clientId, roleId });
  const payload = { plugin_id: pluginId, client_id: clientId };
  await publish(tx, caller, {
    type: PLUGIN_DISABLED_EVENT,
    row: updated.rows[0] as Switch,
    payload,
  });
  return clientId;
}
