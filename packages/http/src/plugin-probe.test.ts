import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifySignature } from './plugin-adapter.ts';
import { probeAdapter } from './plugin-probe.ts';

const SECRET = randomBytes(24).toString('base64url');
/** What the stub answers per route; tests set it before each probe. */
const answers: Record<string, [number, string]> = {};
const server = createServer((request, response) => {
  request.resume();
  request.on('end', () => {
    const path = request.url ?? '';
    const signed = verifySignature(SECRET, request.headers, { method: 'GET', path, body: '' });
    const route = path.split('/').pop() ?? '';
    const [status, body] = signed ? (answers[route] ?? [404, '{}']) : [401, '{}'];
    response.writeHead(status, { 'content-type': 'application/json' }).end(body);
  });
});
let baseUrl = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const probe = (declared: string[], secret = SECRET) =>
  probeAdapter({ baseUrl, account: 'acc-1', secret }, { kind: 'channel', declared });
const details = (result: Awaited<ReturnType<typeof probe>>) =>
  result.checks.map((check) => `${check.name}:${check.ok ? 'ok' : check.detail}`);

describe('probeAdapter (T-551)', () => {
  it('passes when the plugin is up and offers every declared capability', async () => {
    answers.health = [200, '{"up":true}'];
    answers.capabilities = [200, '{"channel":["text","media","webhook"],"pbx":["originate"]}'];
    const result = await probe(['text', 'webhook']);
    expect(result).toMatchObject({ ok: true, verified: ['text', 'webhook'] });
    expect(details(result)).toEqual(['plugin.health:ok', 'plugin.capabilities:ok']);
  });

  it('names a declared capability the plugin does not offer', async () => {
    answers.capabilities = [200, '{"channel":["text"]}'];
    const result = await probe(['text', 'media', 'webhook']);
    expect(result).toMatchObject({ ok: false, verified: ['text'] });
    expect(details(result)[1]).toBe('plugin.capabilities:missing:media,webhook');
  });

  it('reports down, a refused signature, an error status and a bad answer as fixed words', async () => {
    answers.health = [200, '{"up":false,"detail":"<script>"}'];
    expect(details(await probe(['text']))).toEqual(['plugin.health:down']);
    answers.health = [200, '{"up":true}'];
    expect(details(await probe(['text'], 'another-secret-0123456789abcdef'))).toEqual([
      'plugin.health:refused',
    ]);
    answers.health = [503, '{}'];
    expect(details(await probe(['text']))).toEqual(['plugin.health:failed']);
    answers.health = [200, 'not json'];
    expect(details(await probe(['text']))).toEqual(['plugin.health:invalid']);
    answers.health = [200, '{"up":true}'];
    answers.capabilities = [200, '{"channel":"text"}'];
    expect(details(await probe(['text']))[1]).toBe('plugin.capabilities:invalid');
  });

  it('an unreachable plugin fails without its address in the result', async () => {
    const result = await probeAdapter(
      { baseUrl: 'http://127.0.0.1:1', account: 'acc-1', secret: SECRET },
      { kind: 'pbx', declared: ['originate'] },
    );
    expect(details(result)).toEqual(['plugin.health:unreachable']);
    expect(JSON.stringify(result)).not.toContain('127.0.0.1');
  });
});
