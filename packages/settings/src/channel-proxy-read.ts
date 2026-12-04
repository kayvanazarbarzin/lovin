// Reads the tenant's active `channels.proxy` (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import { CHANNEL_PROXY_KEY, channelProxySchema, type ProxyProvider } from './channel-proxy.ts';
import { readSecret, type Kek } from './secrets.ts';
import { activeValues } from './values.ts';

export interface ChannelProxy {
  url: string;
  /** Basic auth for the proxy (Proxy-Authorization); null without username. */
  auth: { username: string; password: string } | null;
  providers: readonly ProxyProvider[];
}

type Database = Parameters<typeof activeValues>[0];

/** The tenant's active proxy, or null when none is set (or the stored value no longer parses). */
export async function readChannelProxy(
  db: Database,
  kek: Kek,
  tenantId: string,
): Promise<ChannelProxy | null> {
  const values = await activeValues(db, tenantId, 'prod', [CHANNEL_PROXY_KEY]);
  const parsed = channelProxySchema.safeParse(values.get(CHANNEL_PROXY_KEY)?.value);
  if (!parsed.success) return null;
  const { url, username, password_secret: secretName, providers } = parsed.data;
  if (!username) return { url, auth: null, providers };
  const password = secretName ? await readSecret(db, kek, { tenantId, name: secretName }) : null;
  return { url, auth: { username, password: password ?? '' }, providers };
}
