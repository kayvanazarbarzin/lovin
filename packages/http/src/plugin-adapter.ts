// HTTP adapter contract between Lavin's gateways and a plugin driver (T-548, ADR-012 §2 adapters;
// docs/api/plugin-adapter.yaml). Both directions sign every request: `X-Lavin-Timestamp` (unix
// seconds) and `X-Lavin-Signature: v1=<hex>`, the HMAC-SHA256 under the account's shared secret of
// `v1:<timestamp>:<METHOD> <path>:<raw body>`. Method and path (which holds the account id) are
// signed, so a captured request cannot be replayed on another route or account; the timestamp
// bounds replays to SIGNATURE_WINDOW_S. A receiver checks the signature on the raw body before it
// parses it. The gateway reaches a plugin only through its own proxy at `adapterBaseUrl`, a name
// derived from the plugin id the operator installed, never an admin-entered URL.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TIMESTAMP_HEADER = 'x-lavin-timestamp';
export const SIGNATURE_HEADER = 'x-lavin-signature';
export const SIGNATURE_WINDOW_S = 300;
/** The plugin serves the adapter contract on this port; its proxy forwards ADAPTER_PROXY_PORT. */
export const PLUGIN_ADAPTER_PORT = 8081;
export const ADAPTER_PROXY_PORT = 3130;
export const ADAPTER_PREFIX = '/adapter/v1';
/** Where a channel plugin posts inbound messages, below Lavin's `CHANNEL_PUBLIC_URL`. */
export const PLUGIN_WEBHOOK_PATH = '/api/v1/channels/plugin/webhook';

/** What the contract carries per adapter kind (manifest `adapters.<kind>.capabilities`). */
export const ADAPTER_CAPABILITIES = {
  channel: ['text', 'media', 'webhook'],
  pbx: ['originate', 'transfer', 'hangup', 'queue_status', 'agent_state'],
} as const;

/** The routes a gateway calls, below `<base>/adapter/v1/<account id>`. */
export const ADAPTER_ROUTES = {
  health: { method: 'GET', path: '/health' },
  capabilities: { method: 'GET', path: '/capabilities' },
  channelSend: { method: 'POST', path: '/channel/send' },
  pbxChannels: { method: 'GET', path: '/pbx/channels' },
  pbxEvents: { method: 'GET', path: '/pbx/events' },
  pbxOriginate: { method: 'POST', path: '/pbx/originate' },
  pbxTransfer: { method: 'POST', path: '/pbx/transfer' },
  pbxHangup: { method: 'POST', path: '/pbx/hangup' },
  pbxQueues: { method: 'GET', path: '/pbx/queues' },
  pbxAgent: { method: 'GET', path: '/pbx/agents/{extension}' },
} as const;
export type AdapterRoute = (typeof ADAPTER_ROUTES)[keyof typeof ADAPTER_ROUTES];

/** The plugin's proxy on the `plugin-adapters` network (compose service `plugin-<slug>-proxy`). */
export const adapterBaseUrl = (pluginId: string) =>
  `http://plugin-${pluginId.replaceAll('.', '--')}-proxy:${ADAPTER_PROXY_PORT}`;

export interface SignedRequest {
  method: string;
  /** Path and query exactly as sent, e.g. `/adapter/v1/<account>/pbx/events?cursor=7`. */
  path: string;
  body: string;
}

function digest(secret: string, timestamp: string, request: SignedRequest) {
  const message = `v1:${timestamp}:${request.method.toUpperCase()} ${request.path}:${request.body}`;
  return createHmac('sha256', secret).update(message).digest('hex');
}

export function signatureHeaders(secret: string, request: SignedRequest, now = Date.now()) {
  const timestamp = String(Math.floor(now / 1000));
  const signature = `v1=${digest(secret, timestamp, request)}`;
  return { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature };
}

type Headers = Record<string, string | string[] | undefined>;

/** Constant-time check of a signed request; false for a missing, stale or wrong signature. */
export function verifySignature(
  secret: string,
  headers: Headers,
  request: SignedRequest,
  now = Date.now(),
): boolean {
  const timestamp = headers[TIMESTAMP_HEADER];
  const given = headers[SIGNATURE_HEADER];
  if (typeof timestamp !== 'string' || typeof given !== 'string') return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > SIGNATURE_WINDOW_S) return false;
  const expected = Buffer.from(`v1=${digest(secret, timestamp, request)}`);
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** A failed adapter call; the message names the route and status, never the secret. */
export class AdapterError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'AdapterError';
    this.status = status;
  }
}

/** Room for the largest answer of the contract, a snapshot of 5000 PBX channels. */
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;

async function readCapped(response: Response, route: string): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw new AdapterError(`plugin ${route}: answer too large`, response.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface AdapterTarget {
  baseUrl: string;
  /** Channel account or PBX connection id: the plugin's key for the secret. */
  account: string;
  secret: string;
}

export interface AdapterCall {
  route: AdapterRoute;
  /** Replaces `{name}` in the route path; encoded. */
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /** Aborts the call early (a driver stopping during a long poll). */
  signal?: AbortSignal | undefined;
}

function pathOf(target: AdapterTarget, call: AdapterCall) {
  let path = call.route.path as string;
  for (const [name, value] of Object.entries(call.params ?? {}))
    path = path.replace(`{${name}}`, encodeURIComponent(value));
  const query = new URLSearchParams(call.query).toString();
  return `${ADAPTER_PREFIX}/${encodeURIComponent(target.account)}${path}${query ? `?${query}` : ''}`;
}

async function exchange(target: AdapterTarget, call: AdapterCall, label: string) {
  const { method } = call.route;
  const path = pathOf(target, call);
  const body = call.body === undefined ? '' : JSON.stringify(call.body);
  try {
    const response = await fetch(new URL(path, target.baseUrl), {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...signatureHeaders(target.secret, { method, path, body }),
      },
      ...(body ? { body } : {}),
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(call.timeoutMs ?? 10_000),
        ...(call.signal ? [call.signal] : []),
      ]),
    });
    return { status: response.status, ok: response.ok, text: await readCapped(response, label) };
  } catch (error) {
    // Network errors and timeouts can carry the URL; the label is enough to act on.
    if (error instanceof AdapterError) throw error;
    throw new AdapterError(`plugin ${label}: unreachable`);
  }
}

/** One signed JSON call to a plugin; resolves to the parsed answer (validate it at the caller). */
export async function callAdapter(target: AdapterTarget, call: AdapterCall): Promise<unknown> {
  const label = `${call.route.method} ${call.route.path}`;
  const response = await exchange(target, call, label);
  const { text } = response;
  if (!response.ok) throw new AdapterError(`plugin ${label}: ${response.status}`, response.status);
  try {
    return text ? (JSON.parse(text) as unknown) : {};
  } catch {
    throw new AdapterError(`plugin ${label}: answer is not JSON`, response.status);
  }
}
