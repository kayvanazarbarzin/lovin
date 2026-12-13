import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ADAPTER_PREFIX,
  ADAPTER_ROUTES,
  adapterBaseUrl,
  AdapterError,
  callAdapter,
  signatureHeaders,
  verifySignature,
} from './plugin-adapter.ts';

const SECRET = 'shared-secret-of-one-account';
const request = { method: 'POST', path: '/adapter/v1/a1/channel/send', body: '{"to":"x"}' };

describe('adapter signatures', () => {
  it('verifies its own signature and nothing that was changed', () => {
    const headers = signatureHeaders(SECRET, request);
    expect(verifySignature(SECRET, headers, request)).toBe(true);
    expect(verifySignature('another secret', headers, request)).toBe(false);
    expect(verifySignature(SECRET, headers, { ...request, body: '{"to":"y"}' })).toBe(false);
    expect(
      verifySignature(SECRET, headers, { ...request, path: '/adapter/v1/a2/channel/send' }),
    ).toBe(false);
    expect(verifySignature(SECRET, headers, { ...request, method: 'GET' })).toBe(false);
  });

  it('refuses stale, future, missing and malformed headers', () => {
    const now = Date.now();
    const old = signatureHeaders(SECRET, request, now - 301_000);
    expect(verifySignature(SECRET, old, request, now)).toBe(false);
    const ahead = signatureHeaders(SECRET, request, now + 301_000);
    expect(verifySignature(SECRET, ahead, request, now)).toBe(false);
    const fresh = signatureHeaders(SECRET, request, now - 299_000);
    expect(verifySignature(SECRET, fresh, request, now)).toBe(true);
    expect(verifySignature(SECRET, {}, request)).toBe(false);
    const headers = signatureHeaders(SECRET, request);
    expect(verifySignature(SECRET, { ...headers, 'x-lavin-timestamp': '1e9' }, request)).toBe(
      false,
    );
    expect(verifySignature(SECRET, { ...headers, 'x-lavin-signature': ['a', 'b'] }, request)).toBe(
      false,
    );
  });

  it('names the plugin proxy after the plugin id', () => {
    expect(adapterBaseUrl('acme.sms-gate')).toBe('http://plugin-acme--sms-gate-proxy:3130');
  });
});

describe('callAdapter', () => {
  const seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] =
    [];
  let answer: { status: number; body: string } = { status: 200, body: '{}' };
  const server = createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk: Buffer) => (body += chunk.toString()));
    incoming.on('end', () => {
      seen.push({
        method: incoming.method ?? '',
        url: incoming.url ?? '',
        headers: incoming.headers,
        body,
      });
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(answer.body);
    });
  });
  let baseUrl = '';
  const last = () => {
    const got = seen.at(-1);
    if (!got) throw new Error('the plugin got no request');
    return got;
  };
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const target = () => ({ baseUrl, account: 'acc-1', secret: SECRET });

  it('sends a request the plugin can verify', async () => {
    answer = { status: 200, body: '{"provider_ref":"m-1"}' };
    const result = await callAdapter(target(), {
      route: ADAPTER_ROUTES.channelSend,
      body: { to: 'x', text: 'hi' },
    });
    expect(result).toEqual({ provider_ref: 'm-1' });
    const got = last();
    expect(got.url).toBe('/adapter/v1/acc-1/channel/send');
    expect(got.headers['content-type']).toBe('application/json');
    const signed = { method: got.method, path: got.url, body: got.body };
    expect(verifySignature(SECRET, got.headers, signed)).toBe(true);
  });

  it('fills path parameters and the query, both signed', async () => {
    await callAdapter(target(), {
      route: ADAPTER_ROUTES.pbxAgent,
      params: { extension: '10 1' },
      query: { context: 'agents' },
    });
    const got = last();
    expect(got.url).toBe('/adapter/v1/acc-1/pbx/agents/10%201?context=agents');
    expect(verifySignature(SECRET, got.headers, { method: 'GET', path: got.url, body: '' })).toBe(
      true,
    );
  });

  it('turns a refusal, a non-JSON or an oversized answer into an AdapterError', async () => {
    answer = { status: 503, body: '{}' };
    await expect(callAdapter(target(), { route: ADAPTER_ROUTES.health })).rejects.toMatchObject({
      name: 'AdapterError',
      status: 503,
      message: 'plugin GET /health: 503',
    });
    answer = { status: 200, body: 'not json' };
    await expect(callAdapter(target(), { route: ADAPTER_ROUTES.health })).rejects.toThrow(
      'answer is not JSON',
    );
    answer = { status: 200, body: `"${'x'.repeat(2 * 1024 * 1024)}"` };
    await expect(callAdapter(target(), { route: ADAPTER_ROUTES.health })).rejects.toThrow(
      'answer too large',
    );
  });

  it('reports an unreachable plugin without its URL', async () => {
    const error = await callAdapter(
      { ...target(), baseUrl: 'http://127.0.0.1:1' },
      { route: ADAPTER_ROUTES.health },
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as Error).message).toBe('plugin GET /health: unreachable');
  });
});

describe('docs/api/plugin-adapter.yaml', () => {
  const contract = parse(
    readFileSync(new URL('../../../docs/api/plugin-adapter.yaml', import.meta.url), 'utf8'),
  ) as { paths: Record<string, Record<string, unknown>> };

  it('documents every route the gateways call, with its method', () => {
    for (const route of Object.values(ADAPTER_ROUTES)) {
      const path = `${ADAPTER_PREFIX}/{account}${route.path}`;
      expect(contract.paths[path], path).toBeDefined();
      expect(contract.paths[path]?.[route.method.toLowerCase()], path).toBeDefined();
    }
  });

  it('documents the inbound webhook and nothing the gateways do not serve or call', () => {
    const documented = Object.keys(contract.paths).sort();
    const known = Object.values(ADAPTER_ROUTES).map((r) => `${ADAPTER_PREFIX}/{account}${r.path}`);
    known.push('/api/v1/channels/plugin/webhook/{alias}');
    expect(documented).toEqual([...new Set(known)].sort());
  });
});
