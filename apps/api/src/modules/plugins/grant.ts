// What enabling and disabling a plugin writes (T-545, ADR-012 §2 "API in"), inside the caller's
// transaction: a tenant role `plugin.<id>` holding exactly the approved permissions (tenant default
// scope; the binding narrows it to a unit or team), one `service` binding for the plugin's client
// id, the tenant switch, an audit row and `plugin.enabled.v1` / `plugin.disabled.v1` plus
// `authz.changed.v1`, which drops cached access so a disabled plugin's next call is refused.
import { AUTHZ_CHANGED_EVENT, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { PoolClient } from 'pg';
import { writeAudit } from '../audit/index.ts';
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

async function pluginRole(
  tx: PoolClient,
  tenantId: string,
  plugin: InstalledPlugin,
  keys: string[],
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, key) DO UPDATE SET name_fa = EXCLUDED.name_fa,
       version = auth.role.version + 1
     RETURNING id`,
    [tenantId, `plugin.${plugin.id}`, plugin.name],
  );
  const roleId = rows[0]?.id ?? '';
  await tx.query('DELETE FROM auth.role_permission WHERE role_id = $1', [roleId]);
  await tx.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     SELECT $1, key, 'allow', 'tenant' FROM unnest($2::text[]) AS key`,
    [roleId, keys],
  );
  return roleId;
}

const unbind = (tx: PoolClient, tenantId: string, clientId: string) =>
  tx.query(
    `DELETE FROM auth.role_binding
      WHERE tenant_id = $1 AND principal_type = 'service' AND principal_id = $2`,
    [tenantId, clientId],
  );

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
  const roleId = await pluginRole(tx, tenantId, plugin, grant.permissions);
  await unbind(tx, tenantId, clientId);
  await tx.query(
    `INSERT INTO auth.role_binding
       (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id, granted_by)
     VALUES ($1, 'service', $2, $3, $4::auth.scope_type, $5, $6)`,
    [tenantId, clientId, roleId, grant.scope_type, grant.scope_id, caller.actorId],
  );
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
  await unbind(tx, tenantId, current.client_id);
  const updated = await tx.query<Switch>(
    `UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL, changed_by = $3,
            changed_at = now(), version = version + 1
      WHERE tenant_id = $1 AND plugin_id = $2 RETURNING id, version`,
    [tenantId, pluginId, caller.actorId],
  );
  await tx.query('DELETE FROM auth.role WHERE id = $1 AND tenant_id = $2', [
    current.role_id,
    tenantId,
  ]);
  const payload = { plugin_id: pluginId, client_id: current.client_id };
  await publish(tx, caller, {
    type: PLUGIN_DISABLED_EVENT,
    row: updated.rows[0] as Switch,
    payload,
  });
  return current.client_id;
}
