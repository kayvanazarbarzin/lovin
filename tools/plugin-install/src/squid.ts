// squid.conf of one plugin's egress proxy (ADR-012 §5; owner 2026-12-13: Squid). Allowed: Lavin's
// API (any path) and, on the issuer, only the token, certs and discovery endpoints of its realm
// (path rules hold for plain http; an https issuer is reached by CONNECT and Squid cannot see the
// path), then the manifest's egress hosts by exact name on 80/443, CONNECT only to 443. Names are
// matched without reverse DNS, and anything that resolves to a private, loopback, link-local,
// NAT64 or documentation address is refused, so an egress name cannot be pointed inside. No cache.
// With UI slots (T-547) a second port is a reverse proxy to the plugin's own pages and nothing else.
// With adapters (T-548) a third port is a reverse proxy to the plugin's adapter routes only, for
// Lavin's gateways; a channel adapter may also post to Lavin's channel webhook path for plugins.
// With events (T-546) the same port also forwards `POST /events/v1`, the worker's deliveries.
import {
  ADAPTER_PREFIX,
  ADAPTER_PROXY_PORT,
  EVENTS_PATH,
  PLUGIN_ADAPTER_PORT,
  PLUGIN_WEBHOOK_PATH,
} from '@lavin/http';
import { PLUGIN_UI_PORT, PROXY_PORT, slug, UI_PROXY_PORT } from './compose.ts';
import type { PluginManifest } from './manifest.ts';

const PRIVATE_RANGES = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '::/128',
  '::1/128',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001:db8::/32',
  'fc00::/7',
  'fe80::/10',
  'ff00::/8',
];

interface Target {
  host: string;
  port: string;
  https: boolean;
  /** Squid urlpath_regex the request must match (plain http only). */
  path?: string;
}

function target(url: string, path?: (pathname: string) => string): Target {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`not an http(s) URL: ${url}`);
  const https = parsed.protocol === 'https:';
  const port = parsed.port || (https ? '443' : '80');
  const base = parsed.pathname.replace(/\/+$/, '');
  return { host: parsed.hostname, port, https, ...(path ? { path: path(base) } : {}) };
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const issuerPaths = (realm: string) =>
  `^${escapeRegex(realm)}/(protocol/openid-connect/(token|certs)|\\.well-known/openid-configuration)$`;
const webhookPaths = (base: string) =>
  `^${escapeRegex(base + PLUGIN_WEBHOOK_PATH)}/[A-Za-z0-9_-]+$`;

function lavinRules(targets: Target[]) {
  const acls = targets.flatMap((item, index) => [
    `acl lavin_${index} dstdomain -n ${item.host}`,
    `acl lavin_${index}_port port ${item.port}`,
    ...(item.path && !item.https ? [`acl lavin_${index}_path urlpath_regex ${item.path}`] : []),
  ]);
  const access = targets.map((item, index) => {
    const path = item.path && !item.https ? ` lavin_${index}_path` : '';
    const method = item.https ? 'CONNECT' : '!CONNECT';
    return `http_access allow ${method} lavin_${index} lavin_${index}_port${path}`;
  });
  return { acls, access };
}

/** Requests on the UI port go to the plugin's pages only (never direct, no other peer). */
function uiRules(pluginId: string) {
  const plugin = `plugin-${slug(pluginId)}`;
  return {
    ports: [`http_port ${UI_PROXY_PORT} accel no-vhost defaultsite=${plugin} name=ui`],
    acls: [
      'acl ui myportname ui',
      `cache_peer ${plugin} parent ${PLUGIN_UI_PORT} 0 no-query no-digest originserver name=pages`,
      'cache_peer_access pages allow ui',
      'cache_peer_access pages deny all',
      'never_direct allow ui',
    ],
    access: ['http_access allow ui'],
  };
}

/** Requests on the adapter port go to the plugin's adapter routes (T-548) and event path only. */
function adapterRules(pluginId: string, serves: { adapters: boolean; events: boolean }) {
  const plugin = `plugin-${slug(pluginId)}`;
  const paths = [
    ...(serves.adapters ? [`^${escapeRegex(ADAPTER_PREFIX)}/`] : []),
    ...(serves.events ? [`^${escapeRegex(EVENTS_PATH)}$`] : []),
  ];
  return {
    ports: [`http_port ${ADAPTER_PROXY_PORT} accel no-vhost defaultsite=${plugin} name=adapter`],
    acls: [
      'acl adapter myportname adapter',
      `acl adapter_path urlpath_regex ${paths.join(' ')}`,
      `cache_peer ${plugin} parent ${PLUGIN_ADAPTER_PORT} 0 no-query no-digest originserver name=adapter_peer`,
      'cache_peer_access adapter_peer allow adapter',
      'cache_peer_access adapter_peer deny all',
      'never_direct allow adapter',
    ],
    access: ['http_access allow adapter adapter_path', 'http_access deny adapter'],
  };
}

const NONE = { ports: [], acls: [], access: [] };

export interface SquidInput {
  pluginId: string;
  egress: string[];
  apiUrl: string;
  issuer: string;
  ui: boolean;
  adapters?: PluginManifest['adapters'];
  /** The plugin subscribes to events (T-546). */
  events?: boolean;
  /** Lavin's channel ingress, reachable for a channel adapter's webhook posts. */
  channelUrl?: string | undefined;
}

function lavinTargets(input: SquidInput) {
  const channel = input.adapters?.channel && input.channelUrl;
  return [
    target(input.apiUrl),
    target(input.issuer, issuerPaths),
    ...(channel ? [target(channel, webhookPaths)] : []),
  ];
}

function adapterSection(input: SquidInput) {
  const serves = {
    adapters: Boolean(input.adapters?.channel ?? input.adapters?.pbx),
    events: input.events === true,
  };
  return serves.adapters || serves.events ? adapterRules(input.pluginId, serves) : NONE;
}

export function renderSquidConf(input: SquidInput) {
  const lavin = lavinRules(lavinTargets(input));
  const ui = input.ui ? uiRules(input.pluginId) : NONE;
  const adapter = adapterSection(input);
  const egress = input.egress.length > 0;
  const lines = [
    `# Egress proxy of plugin ${input.pluginId}. Generated by pnpm plugin:install; do not edit.`,
    `http_port ${PROXY_PORT}`,
    ...ui.ports,
    ...adapter.ports,
    'acl CONNECT method CONNECT',
    'acl ssl_port port 443',
    'acl web_ports port 80 443',
    `acl to_private dst ${PRIVATE_RANGES.join(' ')}`,
    ...lavin.acls,
    ...(egress ? [`acl egress_hosts dstdomain -n ${input.egress.join(' ')}`] : []),
    ...ui.acls,
    ...adapter.acls,
    ...ui.access,
    ...adapter.access,
    ...lavin.access,
    // Port checks first: they need no DNS lookup, so a wrong port is refused at once (T-549).
    'http_access deny CONNECT !ssl_port',
    'http_access deny !web_ports',
    'http_access deny to_private',
    ...(egress ? ['http_access allow egress_hosts'] : []),
    'http_access deny all',
    'cache deny all',
    'via off',
    'forwarded_for delete',
    'pid_filename none',
    'coredump_dir /tmp',
    // The image's entrypoint writes it: /etc/hosts without IPv6 lines (T-549, Dockerfile).
    'hosts_file /tmp/hosts',
    'pinger_enable off',
    'access_log stdio:/dev/stdout',
    'cache_log stdio:/dev/stderr',
    'visible_hostname lavin-plugin-proxy',
  ];
  return lines.join('\n') + '\n';
}
