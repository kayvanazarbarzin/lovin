// Event delivery to plugins (T-546; owner 2026-12-14: Lavin's ES256 key, no shared secret). Lavin
// posts each event to `POST /events/v1` on the plugin's adapter port, only through the plugin's own
// proxy (`adapterBaseUrl`, derived from the installed plugin id, never entered). Headers:
// `X-Lavin-Timestamp`, `X-Lavin-Event-Id`, `X-Lavin-Key-Id` (a key of the tenant's JWKS at
// GET /api/v1/plugins/context-keys) and `X-Lavin-Signature: es256=<base64url of r||s>` over
// `v1:<timestamp>:<plugin client id>:POST /events/v1:<raw body>`. The client id is the audience:
// one tenant key signs for all its plugins, so a delivery must not verify at another plugin. A
// plugin checks the signature on the raw body before it parses it, and drops a body `event_id` it
// has already seen.
import type { JsonWebKey, webcrypto } from 'node:crypto';
import { SIGNATURE_HEADER, SIGNATURE_WINDOW_S, TIMESTAMP_HEADER } from './plugin-adapter.ts';

export const EVENTS_PATH = '/events/v1';
export const KEY_ID_HEADER = 'x-lavin-key-id';
export const EVENT_ID_HEADER = 'x-lavin-event-id';
const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const;
const DELIVERY_TIMEOUT_MS = 10_000;

export interface EventSigningKey {
  kid: string;
  privateKey: webcrypto.CryptoKey;
}

export interface SignedEvent {
  /** The receiving plugin's client id (`plugin.<id>.<tenant>`). */
  audience: string;
  body: string;
}

const messageOf = (timestamp: string, signed: SignedEvent) =>
  new TextEncoder().encode(`v1:${timestamp}:${signed.audience}:POST ${EVENTS_PATH}:${signed.body}`);

export async function eventSignatureHeaders(
  key: EventSigningKey,
  signed: SignedEvent,
  now = Date.now(),
) {
  const timestamp = String(Math.floor(now / 1000));
  const signature = await crypto.subtle.sign(ECDSA, key.privateKey, messageOf(timestamp, signed));
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [KEY_ID_HEADER]: key.kid,
    [SIGNATURE_HEADER]: `es256=${Buffer.from(signature).toString('base64url')}`,
  };
}

export interface ReceivedEvent extends SignedEvent {
  keys: readonly JsonWebKey[];
  headers: Record<string, string | string[] | undefined>;
  now?: number;
}

/** The check a plugin makes (reference for docs/plugins/events.md); false when anything is off. */
export async function verifyEventSignature(received: ReceivedEvent): Promise<boolean> {
  const { headers } = received;
  const timestamp = headers[TIMESTAMP_HEADER];
  const given = headers[SIGNATURE_HEADER];
  if (typeof timestamp !== 'string' || typeof given !== 'string') return false;
  if (!/^\d{1,12}$/.test(timestamp) || !given.startsWith('es256=')) return false;
  const now = received.now ?? Date.now();
  if (Math.abs(now / 1000 - Number(timestamp)) > SIGNATURE_WINDOW_S) return false;
  const kid = headers[KEY_ID_HEADER];
  const jwk = received.keys.find((key) => (key as { kid?: string }).kid === kid);
  if (!jwk) return false;
  const { d: _private, ...publicJwk } = jwk;
  const curve = { name: 'ECDSA', namedCurve: 'P-256' };
  const key = await crypto.subtle.importKey('jwk', publicJwk, curve, false, ['verify']);
  const signature = Buffer.from(given.slice('es256='.length), 'base64url');
  return crypto.subtle.verify(ECDSA, key, signature, messageOf(timestamp, received));
}

export interface EventDelivery extends SignedEvent {
  baseUrl: string;
  eventId: string;
  key: EventSigningKey;
}

/** One signed POST; resolves the HTTP status. Redirects are not followed (a 3xx is a failure). */
export async function postEvent(delivery: EventDelivery): Promise<number> {
  const signed = await eventSignatureHeaders(delivery.key, delivery);
  const response = await fetch(`${delivery.baseUrl}${EVENTS_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [EVENT_ID_HEADER]: delivery.eventId, ...signed },
    body: delivery.body,
    redirect: 'manual',
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}
