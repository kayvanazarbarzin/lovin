// After a disable commits, its `plugin.disabled.v1` removes the plugin's Keycloak client (T-545).
// The binding is already gone, so the API refuses the client at once; removing the client stops
// new tokens everywhere else. packages/events retries this consumer until Keycloak accepts it, and
// under the tenant lock it removes nothing when a later approval enabled the plugin again.
import type { EventHandler } from '@lavin/events';
import { lock, type PluginDirectory } from './change.ts';
import { PLUGIN_DISABLED_EVENT } from './grant.ts';

export const PLUGIN_CLIENTS_CONSUMER = 'api-plugin-clients';

export function onPluginDisabled(directory: PluginDirectory): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== PLUGIN_DISABLED_EVENT) return;
    await lock(tx, event.tenant_id);
    const { rows } = await tx.query<{ enabled: boolean; client_id: string }>(
      'SELECT enabled, client_id FROM conf.plugin_tenant WHERE id = $1 AND tenant_id = $2',
      [event.aggregate_id, event.tenant_id],
    );
    const current = rows[0];
    if (!current || current.enabled) return;
    await directory.removePluginClient(current.client_id);
  };
}
