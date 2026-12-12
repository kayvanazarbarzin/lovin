// @integration — production calls (T-524, PRD EVL-008) on a migrated database with a stand-in
// model runtime: a call with `context` records its prompt key, channel and team on the trace row,
// and only while `feature.eval.production` is on is its question and answer kept for the sampler.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions } from '@lavin/settings';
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
import type { ChatEvent, Provider } from './provider.ts';
import { buildServer } from './server.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const team = randomUUID();
const issuer = await createTestIssuer();
const ANSWER = ['پاسخ ', 'آزمایشی'];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let headers: Record<string, string>;

const usage = { modelVersion: 'stub:1', inputTokens: 5, outputTokens: 2 };
const stub: Provider = {
  async *chat(): AsyncIterable<ChatEvent> {
    for (const text of ANSWER) yield { type: 'delta', text };
    yield { type: 'done', usage };
  },
  embed: () => Promise.reject(new Error('not used')),
  rerank: () => Promise.reject(new Error('not used')),
  ping: () => Promise.resolve(),
};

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
  await pool.query(
    `INSERT INTO aiml.prompt_version
       (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
     VALUES ($1, 'ai.reply', 1, 'کوتاه پاسخ بده.', 'chat', '{}', 'active', $2, $3)`,
    [tenant, randomUUID(), randomUUID()],
  );
  app = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: stub,
  });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
  const token = await issuer.token('service-account-lavin-api', {
    tenant_id: tenant,
    azp: 'lavin-api',
    principal_type: 'service',
  });
  headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}, 600_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

async function chat(body: object) {
  const response = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const done = /event: done\ndata: (.+)/u.exec(text)?.[1];
  return String((JSON.parse(done ?? '{}') as { trace_id?: string }).trace_id);
}

const production = {
  prompt_key: 'ai.reply',
  messages: [
    { role: 'user', content: 'پرسش قبلی' },
    { role: 'assistant', content: 'پاسخ قبلی' },
    { role: 'user', content: 'ساعت کاری شعبه؟' },
  ],
  context: { channel: 'telegram', team_id: team },
};

const exchangeOf = async (traceId: string) =>
  (
    await pool.query<{ question: string; answer: string }>(
      'SELECT question, answer FROM aiml.trace_exchange WHERE trace_id = $1',
      [traceId],
    )
  ).rows;

describe('production calls', () => {
  it('records purpose, channel and team, but keeps no text while the flag is off', async () => {
    const traceId = await chat(production);
    const { rows } = await pool.query(
      'SELECT purpose, channel, team_id FROM aiml.response_trace WHERE id = $1',
      [traceId],
    );
    expect(rows).toEqual([{ purpose: 'ai.reply', channel: 'telegram', team_id: team }]);
    expect(await exchangeOf(traceId)).toEqual([]);
  });

  it('keeps the last question and the whole answer while the flag is on', async () => {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, value, version, status, actor_id)
       VALUES ('feature.eval.production', $1, 'true', 1, 'active', $2)`,
      [tenant, randomUUID()],
    );
    const traceId = await chat(production);
    expect(await exchangeOf(traceId)).toEqual([
      { question: 'ساعت کاری شعبه؟', answer: 'پاسخ آزمایشی' },
    ]);
    const internal = await chat({ messages: [{ role: 'user', content: 'داور' }] });
    expect(await exchangeOf(internal)).toEqual([]);
  });
});
