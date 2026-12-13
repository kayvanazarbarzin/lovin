// @integration — the AI gateway over real Ollama (`pnpm stack:up:ai`, models qwen2.5:7b and bge-m3
// pulled; OLLAMA_URL, default http://127.0.0.1:11434) and a migrated database. Streaming, embed
// dimensions, trace rows, service-token auth, the vLLM driver (against Ollama's OpenAI-compatible
// /v1) and the remote-provider gate (ADR-004 §1).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { AI_MODELS_DEFAULT, CATALOG, syncDefinitions, type AiModels } from '@lavin/settings';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { serviceTokenVerifier } from './auth.ts';
import { ollamaDriver } from './ollama-driver.ts';
import { openAiCompatibleDriver } from './openai-driver.ts';
import { buildServer } from './server.ts';

disableRyukOnWindows();
const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const tenant = randomUUID();
const issuer = await createTestIssuer();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let service: Record<string, string>;

const serviceToken = (tenantId = tenant) =>
  issuer.token('service-account-lavin-worker', {
    tenant_id: tenantId,
    azp: 'lavin-worker',
    principal_type: 'service',
  });

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 4 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'ai', 'هوش')", [tenant]);
  await syncDefinitions(pool, CATALOG);
  app = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: ollamaDriver({ baseUrl: OLLAMA }),
    vllm: openAiCompatibleDriver({ baseUrl: OLLAMA + '/v1', label: 'vllm' }),
  });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
  service = { authorization: `Bearer ${await serviceToken()}`, 'content-type': 'application/json' };
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

async function setting(key: string, value: unknown, people: { actor: string; approver?: string }) {
  await pool.query(
    "UPDATE conf.value SET status = 'superseded' WHERE key = $1 AND status = 'active'",
    [key],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, value, version, status, actor_id, approved_by)
     VALUES ($1, $2, $3, (SELECT count(*) + 1 FROM conf.value WHERE key = $1), $4, $5, $6)`,
    [
      key,
      tenant,
      JSON.stringify(value),
      people.approver === undefined ? 'pending_approval' : 'active',
      people.actor,
      people.approver ?? null,
    ],
  );
}

const useModels = (models: Partial<AiModels>) =>
  setting(
    'ai.models',
    { ...AI_MODELS_DEFAULT, ...models },
    { actor: randomUUID(), approver: randomUUID() },
  );

/** Reads the SSE body as it arrives, noting when each event came in. */
async function streamChat(body: object) {
  const response = await fetch(base + '/v1/chat', {
    method: 'POST',
    headers: { ...service, 'x-correlation-id': randomUUID() },
    body: JSON.stringify(body),
  });
  const events: { event: string; data: Record<string, unknown>; at: number }[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const part of response.body ?? []) {
    buffer += decoder.decode(part as Uint8Array, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const [eventLine = '', dataLine = ''] = block.split('\n');
      events.push({
        event: eventLine.slice(7),
        data: JSON.parse(dataLine.slice(6)),
        at: performance.now(),
      });
    }
  }
  return { response, events };
}

const persian = [{ role: 'user', content: 'در دو جمله بگو تهران پایتخت کدام کشور است.' }];

describe('AI gateway (real Ollama)', () => {
  it('streams a chat reply in chunks and writes a trace row', async () => {
    const { response, events } = await streamChat({ messages: persian, max_tokens: 64 });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const deltas = events.filter((entry) => entry.event === 'delta');
    const done = events.at(-1);
    expect(deltas.length).toBeGreaterThan(3);
    expect(done?.event).toBe('done');
    // Chunks arrive over time, not as one buffered body.
    expect((done?.at ?? 0) - (deltas[0]?.at ?? 0)).toBeGreaterThan(50);
    expect(deltas.map((entry) => entry.data['text']).join('')).toMatch(/ایران/);
    const trace = await pool.query(
      'SELECT tenant_id, model_version, input_tokens, output_tokens, duration_ms FROM aiml.response_trace WHERE id = $1',
      [done?.data['trace_id']],
    );
    expect(trace.rows[0]).toMatchObject({
      tenant_id: tenant,
      model_version: expect.stringMatching(/^ollama:qwen2\.5:7b@/),
    });
    expect(trace.rows[0].output_tokens).toBeGreaterThan(0);
    expect(trace.rows[0].duration_ms).toBeGreaterThan(0);
  });

  it('leads with the active prompt version of a key and records it in the trace', async () => {
    const author = randomUUID();
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO aiml.prompt_version
         (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
       VALUES ($1, 'test.echo', 1, 'فقط کلمهٔ «سیب» را بنویس.', 'fast', '{"max_tokens":16}',
               'active', $2, $3) RETURNING id`,
      [tenant, author, randomUUID()],
    );
    const { events } = await streamChat({
      prompt_key: 'test.echo',
      messages: [{ role: 'user', content: 'شروع' }],
    });
    const done = events.at(-1);
    expect(done?.event).toBe('done');
    expect(done?.data['output_tokens']).toBeLessThanOrEqual(16);
    const trace = await pool.query(
      'SELECT prompt_version_id FROM aiml.response_trace WHERE id = $1',
      [done?.data['trace_id']],
    );
    expect(trace.rows[0].prompt_version_id).toBe(rows[0]?.id);
    const missing = await fetch(base + '/v1/chat', {
      method: 'POST',
      headers: service,
      body: JSON.stringify({ prompt_key: 'test.none', messages: persian }),
    });
    expect(missing.status).toBe(404);
  });

  it('embeds with bge-m3 in 1024 dimensions and keeps the caller correlation id', async () => {
    const correlation = randomUUID();
    const response = await fetch(base + '/v1/embed', {
      method: 'POST',
      headers: { ...service, 'x-correlation-id': correlation },
      body: JSON.stringify({ texts: ['سلام دنیا', 'قیمت محصول چند است؟'] }),
    });
    const body = (await response.json()) as { vectors: number[][]; trace_id: string };
    expect(response.headers.get('x-correlation-id')).toBe(correlation);
    expect(body.vectors.map((vector) => vector.length)).toEqual([1024, 1024]);
    const trace = await pool.query(
      'SELECT correlation_id, model_version FROM aiml.response_trace WHERE id = $1',
      [body.trace_id],
    );
    expect(trace.rows[0]).toMatchObject({
      correlation_id: correlation,
      model_version: expect.stringMatching(/^ollama:bge-m3/),
    });
  });

  it('reranks by relevance', async () => {
    const response = await fetch(base + '/v1/rerank', {
      method: 'POST',
      headers: service,
      body: JSON.stringify({
        query: 'ساعت کاری پشتیبانی',
        documents: [
          'دستور پخت قورمه‌سبزی',
          'پشتیبانی شنبه تا چهارشنبه از ساعت ۸ تا ۱۷ پاسخ می‌دهد',
        ],
      }),
    });
    const body = (await response.json()) as { scores: number[] };
    expect(body.scores[1]).toBeGreaterThan(body.scores[0] ?? 1);
  });

  it('uses the vLLM driver when a purpose is set to vllm (OpenAI-compatible stream)', async () => {
    await useModels({ fast: { provider: 'vllm', model: 'qwen2.5:7b' } });
    const { events } = await streamChat({ purpose: 'fast', messages: persian, max_tokens: 48 });
    expect(events.filter((entry) => entry.event === 'delta').length).toBeGreaterThan(3);
    expect(events.at(-1)?.data['model_version']).toMatch(/^vllm:qwen2\.5:7b/);
  });

  it('refuses calls without a valid service token', async () => {
    const post = (headers: Record<string, string>) =>
      fetch(base + '/v1/embed', {
        method: 'POST',
        headers,
        body: JSON.stringify({ texts: ['x'] }),
      });
    expect((await post({ 'content-type': 'application/json' })).status).toBe(401);
    expect((await post({ ...service, authorization: 'Bearer abc.def.ghi' })).status).toBe(401);
    const user = await issuer.token(randomUUID(), { tenant_id: tenant, azp: 'lavin-web' });
    expect((await post({ ...service, authorization: `Bearer ${user}` })).status).toBe(403);
    // A plugin's client (T-545) reaches only the API, never the gateway.
    const plugin = await issuer.token(randomUUID(), {
      tenant_id: tenant,
      azp: 'plugin.acme.lead-sync.' + tenant,
      principal_type: 'plugin',
    });
    expect((await post({ ...service, authorization: `Bearer ${plugin}` })).status).toBe(401);
  });

  it('is ready while its engines answer, and not when one is down (T-412)', async () => {
    const ready = await fetch(base + '/health/ready');
    expect([ready.status, await ready.json()]).toEqual([200, { status: 'ok' }]);
    const down = buildServer({
      pool,
      verify: async () => ({ ok: false, reason: 'invalid' }),
      ollama: ollamaDriver({ baseUrl: OLLAMA }),
      vllm: openAiCompatibleDriver({ baseUrl: 'http://127.0.0.1:9/v1', label: 'vllm' }),
    });
    const answer = await down.inject({ method: 'GET', url: '/health/ready' });
    expect([answer.statusCode, answer.json()]).toEqual([503, { status: 'unavailable' }]);
    await down.close();
  });
});

describe('remote provider gate (two-person rule + DLP)', () => {
  const remoteChat = async () => {
    const response = await fetch(base + '/v1/chat', {
      method: 'POST',
      headers: service,
      body: JSON.stringify({ messages: persian }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const value = { enabled: true, dlp_approved: true, base_url: 'https://127.0.0.1:9/v1' };

  beforeAll(() => useModels({ chat: { provider: 'openai_compatible_remote', model: 'gpt-x' } }));

  it('is refused while the setting is missing or switched off', async () => {
    expect(await remoteChat()).toMatchObject({ status: 403, body: { reason: 'not_configured' } });
    await setting(
      'ai.remote_provider',
      { ...value, enabled: false },
      { actor: randomUUID(), approver: randomUUID() },
    );
    expect(await remoteChat()).toMatchObject({
      status: 403,
      body: { code: 'REMOTE_PROVIDER_REFUSED', reason: 'disabled' },
    });
  });

  it('is refused while waiting for a second approver; the author cannot be the approver', async () => {
    const author = randomUUID();
    await setting('ai.remote_provider', value, { actor: author });
    expect(await remoteChat()).toMatchObject({ status: 403 });
    await expect(
      pool.query(
        "UPDATE conf.value SET status = 'active', approved_by = actor_id WHERE key = 'ai.remote_provider' AND actor_id = $1",
        [author],
      ),
    ).rejects.toThrow(/value_second_approver/);
    expect(await remoteChat()).toMatchObject({ status: 403 });
  });

  it('passes the gate once two people approved it (the unreachable endpoint then fails upstream)', async () => {
    await setting('ai.remote_provider', value, { actor: randomUUID(), approver: randomUUID() });
    expect(await remoteChat()).toMatchObject({ status: 502, body: { code: 'UPSTREAM_FAILED' } });
  });
});
