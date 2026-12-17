// @integration — the voice bot's call routes (T-558, ADR-014 §5) on a migrated database: only the
// bot's client may open or end a call; the flag, the bot minutes and the STT minutes each refuse a
// call on their own; the end stores the length once, for the caller's own tenant only, and ended
// calls use up the bot minutes. No model is called.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions, VOICE_BOT_DEFAULT } from '@lavin/settings';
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
import { buildServer } from './server.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenants = { on: randomUUID(), off: randomUUID(), noBot: randomUUID(), noStt: randomUUID(), open: randomUUID() };
const sttJobs = mkdtempSync(join(tmpdir(), 'lavin-stt-'));
type Tenant = keyof typeof tenants;
const CONSENT = 'این تماس را دستیار خودکار پاسخ می‌دهد؛ برای کارشناس صفر را بزنید.';
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;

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
  await syncDefinitions(pool, CATALOG);
  for (const [slug, id] of Object.entries(tenants)) {
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $3)', [id, slug.toLowerCase(), 'تماس']);
  }
  await tenantSettings('on', { flag: true, botMinutes: 2, sttMinutes: 10 });
  await tenantSettings('off', { flag: false, botMinutes: 10, sttMinutes: 10 });
  await tenantSettings('noBot', { flag: true, botMinutes: 0, sttMinutes: 10 });
  await tenantSettings('noStt', { flag: true, botMinutes: 10, sttMinutes: 0 });
  await tenantSettings('open', { flag: true, botMinutes: 2, sttMinutes: 10 });
  app = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: ollamaDriver({ baseUrl: 'http://127.0.0.1:9' }),
    // Only configured, never called: the bot's turns go to /v1/transcribe.
    stt: { jobsDir: sttJobs },
  });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
  rmSync(sttJobs, { recursive: true, force: true });
});

async function setting(tenantId: string, key: string, value: unknown) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenantId, JSON.stringify(value), randomUUID()],
  );
}

async function tenantSettings(tenant: Tenant, given: { flag: boolean; botMinutes: number; sttMinutes: number }) {
  const id = tenants[tenant];
  await setting(id, 'feature.cti.voice_bot', given.flag);
  await setting(id, 'ai.stt_minutes_per_month', given.sttMinutes);
  const voice = { ...VOICE_BOT_DEFAULT, consent_text: CONSENT, max_turns: 4 };
  await setting(id, 'cti.voice_bot', { ...voice, monthly_minutes: given.botMinutes });
}

async function call(path: string, tenant: Tenant, client = 'lavin-voice-bot') {
  const token = await issuer.token(`service-account-${client}`, {
    tenant_id: tenants[tenant],
    azp: client,
    principal_type: 'service',
  });
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const calls = async (tenant: Tenant) =>
  Number(
    (await pool.query('SELECT count(*) AS n FROM aiml.voice_call WHERE tenant_id = $1', [tenants[tenant]]))
      .rows[0].n,
  );

describe('voice bot calls', () => {
  it("opens a call with the tenant's consent text, voice and turn limit", async () => {
    const opened = await call('/v1/voice/calls', 'on');
    expect(opened.status).toBe(201);
    expect(opened.body).toEqual({
      call_id: expect.any(String),
      consent_text: CONSENT,
      voice: 'alifthi',
      speaker: 'fleurs',
      max_turns: 4,
      max_seconds: 120,
    });
    const ended = await call(`/v1/voice/calls/${String(opened.body['call_id'])}/end`, 'on');
    expect(ended).toEqual({ status: 200, body: { seconds: expect.any(Number) } });
  });

  it('refuses every client but the bot', async () => {
    const before = await calls('on');
    const opened = await call('/v1/voice/calls', 'on', 'lavin-worker');
    expect(opened).toEqual({ status: 403, body: { status: 403, code: 'VOICE_BOT_ONLY' } });
    const own = await call('/v1/voice/calls', 'on');
    const ended = await call(`/v1/voice/calls/${String(own.body['call_id'])}/end`, 'on', 'lavin-worker');
    expect(ended.status).toBe(403);
    expect(await calls('on')).toBe(before + 1);
    await call(`/v1/voice/calls/${String(own.body['call_id'])}/end`, 'on');
  });

  it('refuses a call while the flag is off, or bot or STT minutes are used up', async () => {
    expect((await call('/v1/voice/calls', 'off')).body).toMatchObject({ status: 404, code: 'FEATURE_DISABLED' });
    expect((await call('/v1/voice/calls', 'noBot')).body).toMatchObject({ status: 429, code: 'VOICE_BUDGET_EXCEEDED' });
    expect((await call('/v1/voice/calls', 'noStt')).body).toMatchObject({ status: 429, code: 'STT_BUDGET_EXCEEDED' });
    expect([await calls('off'), await calls('noBot'), await calls('noStt')]).toEqual([0, 0, 0]);
  });

  it("ends only the caller's own tenant's call, and only once", async () => {
    const opened = await call('/v1/voice/calls', 'on');
    const id = String(opened.body['call_id']);
    expect((await call(`/v1/voice/calls/${id}/end`, 'noBot')).status).toBe(404);
    expect((await call('/v1/voice/calls/not-a-uuid/end', 'on')).status).toBe(404);
    await pool.query("UPDATE aiml.voice_call SET started_at = now() - interval '130 seconds' WHERE id = $1", [id]);
    const first = await call(`/v1/voice/calls/${id}/end`, 'on');
    expect(first.body['seconds']).toBeGreaterThanOrEqual(130);
    expect(first.body['seconds']).toBeLessThan(140);
    expect((await call(`/v1/voice/calls/${id}/end`, 'on')).body).toEqual(first.body);
  });

  it('counts ended calls against the bot minutes', async () => {
    // The 130 s call above used up the tenant's 2 minutes.
    expect((await call('/v1/voice/calls', 'on')).body).toMatchObject({ status: 429, code: 'VOICE_BUDGET_EXCEEDED' });
  });

  it('counts a call still open as long as it has lasted, and limits the next one to what is left', async () => {
    const first = await call('/v1/voice/calls', 'open');
    await pool.query("UPDATE aiml.voice_call SET started_at = now() - interval '100 seconds' WHERE id = $1", [
      first.body['call_id'],
    ]);
    const second = await call('/v1/voice/calls', 'open');
    expect(second.body['max_seconds']).toBeGreaterThan(15);
    expect(second.body['max_seconds']).toBeLessThanOrEqual(20);
    await pool.query("UPDATE aiml.voice_call SET started_at = now() - interval '30 seconds' WHERE id = $1", [
      second.body['call_id'],
    ]);
    expect((await call('/v1/voice/calls', 'open')).body).toMatchObject({ status: 429, code: 'VOICE_BUDGET_EXCEEDED' });
  });
});
