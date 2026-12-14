import type { JsonWebKey } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EVENT_ID_HEADER,
  eventSignatureHeaders,
  postEvent,
  verifyEventSignature,
  type EventSigningKey,
} from './plugin-events.ts';

let key: EventSigningKey;
let jwks: JsonWebKey[];

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  key = { kid: 'k1', privateKey: pair.privateKey };
  jwks = [{ ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' } as JsonWebKey];
});

const audience = 'plugin.acme.mirror.t1';

describe('plugin event signatures (T-546)', () => {
  const body = '{"event_id":"e1"}';
  const check = (headers: Record<string, string>, change: object = {}) =>
    verifyEventSignature({ keys: jwks, headers, body, audience, ...change });

  it('verifies with the public key of the named kid, for the plugin it was sent to', async () => {
    const headers = await eventSignatureHeaders(key, { audience, body });
    expect(await check(headers)).toBe(true);
  });

  it('refuses another body or plugin, an unknown key, a stale or missing signature', async () => {
    const headers = await eventSignatureHeaders(key, { audience, body });
    expect(await check(headers, { body: body.replace('e1', 'e2') })).toBe(false);
    expect(await check(headers, { audience: 'plugin.acme.other.t1' })).toBe(false);
    expect(await check({ ...headers, 'x-lavin-key-id': 'k2' })).toBe(false);
    expect(await check(headers, { now: Date.now() + 301_000 })).toBe(false);
    const { 'x-lavin-signature': _gone, ...unsigned } = headers;
    expect(await check(unsigned)).toBe(false);
  });
});

describe('postEvent', () => {
  const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
  let status = 204;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      seen.push({ headers: request.headers, body });
      if (status === 302) response.setHeader('location', 'http://169.254.169.254/');
      response.writeHead(status).end('ignored');
    });
  });
  let baseUrl = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('posts the signed body to /events/v1 and answers the status', async () => {
    const body = '{"event_id":"e3"}';
    expect(await postEvent({ baseUrl, eventId: 'e3', audience, body, key })).toBe(204);
    const [received] = seen.splice(0);
    expect(received?.body).toBe(body);
    expect(received?.headers[EVENT_ID_HEADER]).toBe('e3');
    const headers = received?.headers ?? {};
    expect(await verifyEventSignature({ keys: jwks, headers, body, audience })).toBe(true);
  });

  it('does not follow a redirect', async () => {
    status = 302;
    expect(await postEvent({ baseUrl, eventId: 'e4', audience, body: '{}', key })).toBe(302);
    expect(seen.splice(0)).toHaveLength(1);
  });
});
