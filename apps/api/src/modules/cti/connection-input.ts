// Request bodies → PBX connection inputs (T-219, T-551). AMI accounts are sealed as JSON
// `{username, secret}`, a plugin's secrets as they are, each in the form the gateway reads. A plugin
// connection's host and port are its proxy's, derived from the plugin id and only shown.
import { adapterBaseUrl } from '@lavin/http';
import type { z } from 'zod';
import type {
  AmiAccount,
  createBody,
  PluginCreate,
  PluginUpdate,
  updateBody,
} from './connection-schema.ts';
import type { ConnectionRow, NewConnection, VersionInput } from './connections.ts';

type CreateBody = z.infer<typeof createBody>;
type UpdateBody = z.infer<typeof updateBody>;

const amiText = (account: AmiAccount) =>
  JSON.stringify({ username: account.username, secret: account.secret });

/** The plugin's proxy on `lavin-plugin-adapters`, as the cti-gateway reaches it. */
function pluginTarget(pluginId: string) {
  const url = new URL(adapterBaseUrl(pluginId));
  return { host: url.hostname, port: Number(url.port), tls: false };
}

export function isPlugin<T extends CreateBody | UpdateBody>(
  body: T,
): body is Extract<T, PluginCreate | PluginUpdate> {
  return 'driver' in body && body.driver === 'plugin';
}

export function newConnection(body: CreateBody): NewConnection {
  if (isPlugin(body)) {
    const { driver: _driver, events_secret, control_secret, ...rest } = body;
    const control = control_secret ? { control: control_secret } : {};
    return { ...rest, ...pluginTarget(body.plugin_id), events: events_secret, ...control };
  }
  const { driver, events_account, control_account, ...rest } = body;
  const control = control_account ? { control: amiText(control_account) } : {};
  return { ...rest, ...(driver ? { driver } : {}), events: amiText(events_account), ...control };
}

/** A plugin update: omitted settings keep the active configuration's. */
function pluginVersion(body: PluginUpdate, connection: ConnectionRow & { plugin_id: string }) {
  return {
    timezone: body.timezone ?? connection.timezone,
    inbound_contexts: body.inbound_contexts ?? connection.inbound_contexts,
    outbound_context: body.outbound_context ?? connection.outbound_context,
    ...pluginTarget(connection.plugin_id),
    events: body.events_secret,
    control: body.control_secret,
  };
}

/** The version input of an update whose driver matches the connection's (the name is not
 * versioned). */
export function versionInput(body: UpdateBody, connection: ConnectionRow): VersionInput {
  const pluginId = connection.plugin_id;
  if (isPlugin(body) && pluginId)
    return pluginVersion(body, { ...connection, plugin_id: pluginId });
  if (isPlugin(body)) throw new Error('plugin body for an AMI connection');
  const { driver: _driver, name: _name, events_account, control_account, ...rest } = body;
  const control = control_account === null ? null : control_account && amiText(control_account);
  return { ...rest, events: events_account && amiText(events_account), control };
}
