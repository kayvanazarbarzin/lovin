// Channel accounts driven by a plugin (T-548). Off by default: such an account is found only while
// its plugin is enabled for the account's tenant (`conf.plugin_tenant.enabled`) and the plugin's
// signed manifest declares a channel adapter; disabling the plugin stops sends, health checks and
// webhooks at once. The adapter address is derived from the plugin id (never admin-entered), so
// no SSRF check is needed; tests and development pass their own `adapterUrl`.
import { adapterBaseUrl } from '@lavin/http';
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import type { CapabilityMatrix, ChannelConnector } from '../connector.ts';
import { declaredChannelCapabilities, pluginConnector } from './connector.ts';

export interface PluginAccountDeps {
  pool: Pool;
  kek: Kek;
  /** Base URL of a plugin's adapter routes; default its proxy on the `plugin-adapters` network. */
  pluginAdapterUrl?: ((pluginId: string) => string) | undefined;
}

export interface PluginAccountRow {
  id: string;
  tenant_id: string;
  plugin_id: string;
  capabilities: CapabilityMatrix;
  secret_name: string;
  declared: unknown;
}

/** The account with the secret Lavin signs with (`credential_ref`) or verifies webhooks with. */
export async function findPluginAccount(
  pool: Pool,
  by: { id: string } | { alias: string },
  secret: 'credential_ref' | 'webhook_secret_ref',
): Promise<PluginAccountRow | undefined> {
  const where = 'id' in by ? 'a.id' : 'a.alias';
  const value = 'id' in by ? by.id : by.alias;
  const { rows } = await pool.query<PluginAccountRow>(
    `SELECT a.id, a.tenant_id, a.plugin_id, a.capabilities, s.name AS secret_name,
            p.manifest->'adapters'->'channel'->'capabilities' AS declared
       FROM chnl.account a
       JOIN conf.secret_ref s ON s.id = a.${secret} AND s.revoked_at IS NULL
       JOIN conf.plugin_tenant pt
         ON pt.plugin_id = a.plugin_id AND pt.tenant_id = a.tenant_id AND pt.enabled
       JOIN conf.plugin p ON p.id = a.plugin_id AND p.manifest->'adapters' ? 'channel'
      WHERE ${where} = $1 AND a.provider = 'plugin' AND a.status = 'active'`,
    [value],
  );
  return rows[0];
}

export interface PluginAccount {
  tenantId: string;
  pluginId: string;
  capabilities: CapabilityMatrix;
  connector: ChannelConnector;
  baseUrl: string;
}

/** The active plugin account by id, or null (unknown, disabled plugin or missing secret). */
export async function loadPluginAccount(
  deps: PluginAccountDeps,
  accountId: string,
): Promise<PluginAccount | null> {
  const row = await findPluginAccount(deps.pool, { id: accountId }, 'credential_ref');
  if (!row) return null;
  const address = { tenantId: row.tenant_id, name: row.secret_name };
  const secret = await readSecret(deps.pool, deps.kek, address);
  if (!secret) return null;
  const baseUrl = (deps.pluginAdapterUrl ?? adapterBaseUrl)(row.plugin_id);
  const declared = declaredChannelCapabilities(row.declared);
  const connector = pluginConnector({ target: { baseUrl, account: row.id, secret }, declared });
  return {
    tenantId: row.tenant_id,
    pluginId: row.plugin_id,
    capabilities: row.capabilities,
    connector,
    baseUrl,
  };
}
