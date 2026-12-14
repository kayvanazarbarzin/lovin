// Plugins an admin may pick as a channel or PBX driver (T-551, ADR-012 §2 adapters): installed,
// enabled for the tenant, and their signed manifest declares that adapter. Capabilities are only the
// contract's names, as the gateways read them (declaredChannelCapabilities / declaredPbxCapabilities).
// Plugins are installed for the whole deployment, so saying a plugin exists tells no tenant secret.
import { ADAPTER_CAPABILITIES, type AdapterKind } from '@lavin/http';
import type { Pool, PoolClient } from 'pg';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface AdapterPlugin {
  id: string;
  name: string;
  version: string;
  publisher: string;
  /** Declared in the manifest for this adapter kind, limited to the contract's names. */
  capabilities: string[];
}

export type AdapterRefusal = 'PLUGIN_NOT_FOUND' | 'PLUGIN_NOT_ENABLED' | 'PLUGIN_ADAPTER_MISSING';

interface PluginRow extends AdapterPlugin {
  enabled: boolean;
  declares: boolean;
}

const COLUMNS = `p.id, coalesce(p.manifest->>'name', p.id) AS name, p.version, p.publisher,
  ARRAY(SELECT jsonb_array_elements_text(coalesce(p.manifest->'adapters'->$2->'capabilities',
    '[]'))) AS capabilities`;

function contractNames(row: AdapterPlugin, kind: AdapterKind): AdapterPlugin {
  const known: readonly string[] = ADAPTER_CAPABILITIES[kind];
  const { id, name, version, publisher } = row;
  const capabilities = known.filter((capability) => row.capabilities.includes(capability));
  return { id, name, version, publisher, capabilities };
}

/** The tenant's enabled plugins that declare a `kind` adapter, by name. */
export async function adapterPlugins(db: Queryable, tenantId: string, kind: AdapterKind) {
  const { rows } = await db.query<AdapterPlugin>(
    `SELECT ${COLUMNS} FROM conf.plugin p
       JOIN conf.plugin_tenant pt ON pt.plugin_id = p.id AND pt.tenant_id = $1 AND pt.enabled
      WHERE p.manifest->'adapters' ? $2 ORDER BY name, p.id`,
    [tenantId, kind],
  );
  return rows.map((row) => contractNames(row, kind));
}

/** The plugin as a `kind` driver for the tenant, or why it cannot be one. */
export async function adapterPlugin(
  db: Queryable,
  input: { tenantId: string; pluginId: string; kind: AdapterKind },
): Promise<AdapterPlugin | AdapterRefusal> {
  const { rows } = await db.query<PluginRow>(
    `SELECT ${COLUMNS}, coalesce(pt.enabled, false) AS enabled,
            coalesce(p.manifest->'adapters' ? $2, false) AS declares
       FROM conf.plugin p
       LEFT JOIN conf.plugin_tenant pt ON pt.plugin_id = p.id AND pt.tenant_id = $1
      WHERE p.id = $3`,
    [input.tenantId, input.kind, input.pluginId],
  );
  const row = rows[0];
  if (!row) return 'PLUGIN_NOT_FOUND';
  if (!row.enabled) return 'PLUGIN_NOT_ENABLED';
  if (!row.declares) return 'PLUGIN_ADAPTER_MISSING';
  return contractNames(row, input.kind);
}
