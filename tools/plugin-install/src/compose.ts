// The compose override for every installed plugin (ADR-012 §5), written as JSON (valid YAML) to
// `infra/compose/plugins/docker-compose.plugins.json`, profile `plugins`. Each plugin gets its own
// internal network shared only with its Squid proxy: no route to postgres, valkey, nats, seaweedfs,
// Jitsi or the Docker host (T-549, sandbox tests in examples/plugin-sample). The proxies sit on their own `plugin-egress` bridge, not on the stack's networks, and
// reach Lavin through the host's published ports (`host.docker.internal`); squid.ts lets a plugin
// reach Lavin's API and token endpoint and the manifest's egress hosts, nothing else. The plugin
// runs non-root on a read-only root fs without capabilities, swap or writable volumes. A plugin
// with UI slots (T-547) serves its pages on PLUGIN_UI_PORT; its proxy forwards them from
// UI_PROXY_PORT, published on the host's loopback only, where the operator's TLS reverse proxy
// sends the plugin's own hostname (its `--ui-origin`); it learns that origin and Lavin's web origin
// from LAVIN_UI_ORIGIN and LAVIN_WEB_ORIGIN (T-549), for its CSP and postMessage target. A plugin
// with adapters (T-548) serves the adapter contract on PLUGIN_ADAPTER_PORT; its proxy forwards it
// from ADAPTER_PROXY_PORT on the internal `plugin-adapters` network, which only the proxies and
// Lavin's gateways join, so the gateways never share a network with plugin code.
import { PLUGIN_ADAPTER_PORT, PLUGIN_WEBHOOK_PATH } from '@lavin/http';
import { takesCalls, type PluginManifest } from './manifest.ts';
import { refuse } from './refusal.ts';

export interface InstalledPlugin {
  manifest: PluginManifest;
  /** Local tag of the loaded, verified image. */
  image: string;
  /** Host port (127.0.0.1) of the plugin's pages; null without UI slots. */
  uiPort: number | null;
  /** The plugin's own origin for its pages (`--ui-origin`); null without UI slots. */
  uiOrigin?: string | null;
}

export interface ComposeContext {
  tenantId: string;
  /** Lavin's public API and OIDC issuer, as a plugin container reaches them (through its proxy). */
  apiUrl: string;
  issuer: string;
  /** Lavin's channel ingress (`CHANNEL_PUBLIC_URL`) as a plugin reaches it; for channel adapters. */
  channelUrl?: string | undefined;
  /** Lavin's web origin, which frames the plugin's pages (from `LAVIN_WEB_URL`). */
  webOrigin?: string | undefined;
}

export const PROXY_PORT = 3128;
export const UI_PROXY_PORT = 3129;
export const PLUGIN_UI_PORT = 8080;
export const NONROOT = '65532:65532';
export const PROXY_IMAGE = 'lavin-plugin-proxy:local';
export const EGRESS_NETWORK = 'plugin-egress';
export const ADAPTER_NETWORK = 'plugin-adapters';
/** Fixed Docker name, so the worker and cti-gateway of any compose project can join it. */
export const ADAPTER_NETWORK_NAME = 'lavin-plugin-adapters';

/** One-to-one (plugin ids have no `--`): `acme.lead-sync` → `acme--lead-sync`. */
export const slug = (pluginId: string) => pluginId.replaceAll('.', '--');
export const clientId = (pluginId: string, tenantId: string) => `plugin.${pluginId}.${tenantId}`;
export const webhookBase = (channelUrl: string) =>
  `${channelUrl.replace(/\/+$/, '')}${PLUGIN_WEBHOOK_PATH}`;

/** A channel adapter posts to Lavin's channel webhook, so that address must be known. */
export function requireChannelUrl(manifest: PluginManifest, context: ComposeContext) {
  if (manifest.adapters.channel && !context.channelUrl)
    refuse('CHANNEL_URL_REQUIRED', `${manifest.id} declares a channel adapter`);
}

function uiEnvironment(plugin: InstalledPlugin, context: ComposeContext) {
  return {
    LAVIN_UI_PORT: String(PLUGIN_UI_PORT),
    ...(plugin.uiOrigin ? { LAVIN_UI_ORIGIN: plugin.uiOrigin } : {}),
    ...(context.webOrigin ? { LAVIN_WEB_ORIGIN: context.webOrigin } : {}),
  };
}

function pluginEnvironment(plugin: InstalledPlugin, context: ComposeContext) {
  const { manifest } = plugin;
  const proxy = `http://plugin-${slug(manifest.id)}-proxy:${PROXY_PORT}`;
  const channel = manifest.adapters.channel && context.channelUrl;
  return {
    LAVIN_PLUGIN_ID: manifest.id,
    LAVIN_API_URL: context.apiUrl,
    LAVIN_OIDC_ISSUER: context.issuer,
    LAVIN_CLIENT_ID: clientId(manifest.id, context.tenantId),
    LAVIN_CLIENT_KEY_FILE: '/run/secrets/client_key',
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: '',
    ...(plugin.uiPort ? uiEnvironment(plugin, context) : {}),
    ...(takesCalls(manifest) ? { LAVIN_ADAPTER_PORT: String(PLUGIN_ADAPTER_PORT) } : {}),
    ...(channel ? { LAVIN_CHANNEL_WEBHOOK_URL: webhookBase(channel) } : {}),
  };
}

function pluginService(plugin: InstalledPlugin, context: ComposeContext) {
  const { manifest } = plugin;
  const name = slug(manifest.id);
  return {
    profiles: ['plugins'],
    image: plugin.image,
    pull_policy: 'never',
    restart: 'unless-stopped',
    user: NONROOT,
    read_only: true,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    tmpfs: ['/tmp:size=16m'],
    pids_limit: 128,
    mem_limit: `${manifest.resources.memory_mb}m`,
    memswap_limit: `${manifest.resources.memory_mb}m`,
    cpus: manifest.resources.cpus,
    networks: [`plugin-${name}`],
    environment: pluginEnvironment(plugin, context),
    secrets: [{ source: `plugin-${name}-key`, target: 'client_key' }],
  };
}

function proxyService(plugin: InstalledPlugin) {
  const pluginId = plugin.manifest.id;
  const { uiPort } = plugin;
  const name = slug(pluginId);
  const adapters = takesCalls(plugin.manifest) ? [ADAPTER_NETWORK] : [];
  return {
    profiles: ['plugins'],
    build: { context: './plugin-proxy' },
    image: PROXY_IMAGE,
    restart: 'unless-stopped',
    read_only: true,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    tmpfs: ['/run/squid', '/tmp'],
    pids_limit: 64,
    mem_limit: '128m',
    cpus: 0.25,
    // Not on `edge` (Keycloak, Jitsi by name): out to the host and the internet, as squid.conf allows.
    networks: [`plugin-${name}`, EGRESS_NETWORK, ...adapters],
    // Squid resolves its peer (the plugin) only at start and then hourly, so it starts after the
    // plugin and restarts with it when compose recreates it (T-549); a plain restart keeps the IP.
    depends_on: { [`plugin-${name}`]: { condition: 'service_started', restart: true } },
    extra_hosts: ['host.docker.internal:host-gateway'],
    volumes: [`./plugins/${pluginId}/squid.conf:/etc/squid/squid.conf:ro`],
    ...(uiPort ? { ports: [`127.0.0.1:${uiPort}:${UI_PROXY_PORT}`] } : {}),
  };
}

// Internal: no route out. Isolated gateway (Docker 28+): the bridge has no address on the host
// either, so the plugin cannot reach what listens on the Docker host's own interfaces (T-549).
const PLUGIN_NETWORK = {
  internal: true,
  driver_opts: {
    'com.docker.network.bridge.gateway_mode_ipv4': 'isolated',
    'com.docker.network.bridge.gateway_mode_ipv6': 'isolated',
  },
};

export function renderOverride(plugins: readonly InstalledPlugin[], context: ComposeContext) {
  const services: Record<string, unknown> = {};
  const networks: Record<string, unknown> = { [EGRESS_NETWORK]: {} };
  const secrets: Record<string, unknown> = {};
  for (const plugin of plugins) {
    const id = plugin.manifest.id;
    const name = slug(id);
    services[`plugin-${name}`] = pluginService(plugin, context);
    services[`plugin-${name}-proxy`] = proxyService(plugin);
    networks[`plugin-${name}`] = PLUGIN_NETWORK;
    secrets[`plugin-${name}-key`] = { file: `./plugins/${id}/client-key.pem` };
  }
  if (plugins.some((plugin) => takesCalls(plugin.manifest)))
    networks[ADAPTER_NETWORK] = { name: ADAPTER_NETWORK_NAME, internal: true };
  const header =
    'Generated by pnpm plugin:install (T-545). Do not edit: reinstall a plugin instead.';
  return JSON.stringify({ 'x-lavin-note': header, services, networks, secrets }, null, 2) + '\n';
}
