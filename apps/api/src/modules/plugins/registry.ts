// Reads behind /admin/plugins (T-545): installed plugins (`conf.plugin`, install-wide), this tenant's
// switch (`conf.plugin_tenant`), its pending `plugin.enable` request and the scopes a binding may use.
import type { Pool, PoolClient } from 'pg';
import type { EnableInput, PluginView } from './schema.ts';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export const ENABLE_KIND = 'plugin.enable';
const UTC = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
const at = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', ${UTC})`;

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  publisher: string;
  license: string;
  permissions: string[];
  egress: string[];
  installed_at: string;
  client_jwk: object;
}

export interface EnableRequest {
  id: string;
  requested_by: string;
  created_at: string;
  payload: EnableInput & { plugin_id: string };
}

const PLUGIN_COLUMNS = `id, manifest->>'name' AS name, version, publisher, license,
  ARRAY(SELECT jsonb_array_elements_text(coalesce(manifest->'permissions', '[]'))) AS permissions,
  ARRAY(SELECT jsonb_array_elements_text(coalesce(manifest->'egress', '[]'))) AS egress,
  ${at('installed_at')} AS installed_at, client_jwk`;

export async function findPlugin(db: Queryable, pluginId: string, options = { lock: false }) {
  const { rows } = await db.query<InstalledPlugin>(
    `SELECT ${PLUGIN_COLUMNS} FROM conf.plugin WHERE id = $1${options.lock ? ' FOR SHARE' : ''}`,
    [pluginId],
  );
  return rows[0] ?? null;
}

export async function findRequest(db: Queryable, tenantId: string, requestId: string) {
  const { rows } = await db.query<EnableRequest>(
    `SELECT id, requested_by, payload, ${at('created_at')} AS created_at FROM auth.change_request
      WHERE tenant_id = $1 AND id = $2 AND kind = $3 AND status = 'pending'`,
    [tenantId, requestId, ENABLE_KIND],
  );
  return rows[0] ?? null;
}

export async function pendingFor(db: Queryable, tenantId: string, pluginId: string) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM auth.change_request WHERE tenant_id = $1 AND kind = $2 AND status = 'pending'
        AND payload->>'plugin_id' = $3`,
    [tenantId, ENABLE_KIND, pluginId],
  );
  return rows[0]?.id ?? null;
}

/** The scopes of the tenant: a binding names one of these or the whole tenant. */
export async function scopeChoices(db: Queryable, tenantId: string) {
  const units = await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM orgs.business_unit WHERE tenant_id = $1 ORDER BY name, id',
    [tenantId],
  );
  const teams = await db.query<{ id: string; name: string; business_unit_id: string }>(
    'SELECT id, name, business_unit_id FROM orgs.team WHERE tenant_id = $1 ORDER BY name, id',
    [tenantId],
  );
  return { business_units: units.rows, teams: teams.rows };
}

type Switch = NonNullable<PluginView['tenant']> & { plugin_id: string };
type Pending = NonNullable<PluginView['pending']> & { plugin_id: string };

async function tenantState(db: Queryable, tenantId: string) {
  const switches = await db.query<Switch>(
    `SELECT plugin_id, enabled, plugin_version, permissions, scope_type::text AS scope_type,
            scope_id, client_id, ${at('changed_at')} AS changed_at
       FROM conf.plugin_tenant WHERE tenant_id = $1`,
    [tenantId],
  );
  const pending = await db.query<Pending>(
    `SELECT id, requested_by, ${at('created_at')} AS created_at, payload->>'plugin_id' AS plugin_id,
            ARRAY(SELECT jsonb_array_elements_text(payload->'permissions')) AS permissions,
            payload->>'scope_type' AS scope_type, (payload->>'scope_id')::uuid AS scope_id
       FROM auth.change_request WHERE tenant_id = $1 AND kind = $2 AND status = 'pending'`,
    [tenantId, ENABLE_KIND],
  );
  return { switches: switches.rows, pending: pending.rows };
}

export async function pluginsView(db: Queryable, tenantId: string) {
  const plugins = await db.query<InstalledPlugin>(
    `SELECT ${PLUGIN_COLUMNS} FROM conf.plugin ORDER BY id`,
  );
  const state = await tenantState(db, tenantId);
  const choices = await scopeChoices(db, tenantId);
  const view = plugins.rows.map(({ client_jwk: _key, ...plugin }): PluginView => {
    const own = state.switches.find((row) => row.plugin_id === plugin.id);
    const waiting = state.pending.find((row) => row.plugin_id === plugin.id);
    const tenant = own ? (({ plugin_id: _id, ...row }) => row)(own) : null;
    const pending = waiting ? (({ plugin_id: _id, ...row }) => row)(waiting) : null;
    return { ...plugin, tenant, pending };
  });
  return { plugins: view, choices };
}
