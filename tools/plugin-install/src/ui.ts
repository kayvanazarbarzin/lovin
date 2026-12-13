// Where a plugin's pages are served (T-547, ADR-012 §2 UI): its own origin, given by the operator
// (`--ui-origin`), and a host port on 127.0.0.1 the operator's TLS reverse proxy forwards that
// hostname to. The origin must not be Lavin's own host, so Lavin's cookies never reach the plugin;
// plain http is accepted only on localhost and 127.0.0.1 (development).
import type { PoolClient } from 'pg';
import type { PluginManifest } from './manifest.ts';
import { refuse } from './refusal.ts';

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;
const LOCAL = new Set(['localhost', '127.0.0.1']);
const PORTS = { first: 9101, last: 9199 };

/** The checked origin, or null for a plugin without slots. */
export function uiOrigin(manifest: PluginManifest, value: string | undefined): string | null {
  if (manifest.slots.length === 0) return null;
  if (!value) return refuse('UI_ORIGIN_REQUIRED', `${manifest.id} declares UI slots`);
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.origin !== value || !ORIGIN.test(value))
    return refuse('UI_ORIGIN_INVALID', `${value} is not a bare http(s) origin`);
  if (url.protocol !== 'https:' && !LOCAL.has(url.hostname))
    return refuse('UI_ORIGIN_INVALID', `${value} must use https`);
  return value;
}

/** The plugin's existing port, else the lowest free one; called under the install lock. */
export async function uiPort(tx: PoolClient, pluginId: string): Promise<number> {
  const { rows } = await tx.query<{ port: number | null }>(
    `SELECT coalesce(
       (SELECT ui_port FROM conf.plugin WHERE id = $1),
       (SELECT min(port) FROM generate_series($2::int, $3::int) AS port
         WHERE port NOT IN (SELECT ui_port FROM conf.plugin WHERE ui_port IS NOT NULL))) AS port`,
    [pluginId, PORTS.first, PORTS.last],
  );
  const port = rows[0]?.port;
  if (!port) throw new Error(`no free plugin UI port in ${PORTS.first}-${PORTS.last}`);
  return port;
}
