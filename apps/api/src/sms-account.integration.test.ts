// @integration — T-531 on a migrated database with the real permission matrix and a local Kavenegar
// stand-in: an SMS account (API key + line) is created in polling mode with no webhook URL, tested
// (account info, the line's inbox, a test SMS) before it becomes active, refuses webhook mode and
// bot credentials, is denied to a viewer and hidden from another tenant, and its API key appears in
// no response, log line, audit row or outbox payload.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startKavenegar,
  type KavenegarStandIn,
  type TestPerson as Person,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { channelRoutes } from './modules/channels/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const otherTenant = randomUUID();
const issuer = await createTestIssuer();
const kek = kekFromBytes(randomBytes(32));
const GOOD = randomBytes(24).toString('hex');
const BAD = randomBytes(24).toString('hex');
const line = '2000660110';
const logs: string[] = [];
const bodies: string[] = [];
let database: Awaited<ReturnType<typeof startMigratedDatabase>>['database'];
let pool: pg.Pool;
let app: FastifyInstance;
let kavenegar: KavenegarStandIn;
let people: Record<'admin' | 'viewer' | 'stranger', Person>;

async function call(who: Person, options: InjectOptions) {
  const response = await app.inject({
    ...options,
    url: '/api/v1' + String(options.url),
    headers: who.headers,
  });
  bodies.push(response.body);
  return response;
}

const create = (who: Person, apiKey = GOOD) =>
  call(who, {
    method: 'POST',
    url: '/channels/accounts',
    payload: {
      provider: 'kavenegar',
      display_name: 'پیامک پشتیبانی',
      credentials: { api_key: apiKey, line_number: line },
    },
  });
const update = (who: Person, id: string, payload: object) =>
  call(who, {
    method: 'PUT',
    url: `/channels/accounts/${id}`,
    payload: { display_name: 'پیامک پشتیبانی', ...payload },
  });
const test = (who: Person, id: string, recipient?: string) =>
  call(who, {
    method: 'POST',
    url: `/channels/accounts/${id}/test`,
    payload: recipient ? { test_recipient: recipient } : {},
  });

beforeAll(async () => {
  ({ database, pool } = await startMigratedDatabase(4));
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک'), ($2, 'two', 'دو')",
    [tenant, otherTenant],
  );
  const person = (role: string, tenantId = tenant) =>
    createPerson(pool, issuer, { tenantId, role });
  people = {
    admin: await person('system_admin'),
    viewer: await person('viewer'),
    stranger: await person('system_admin', otherTenant),
  };
  kavenegar = await startKavenegar(GOOD);
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    logger: { level: 'debug', stream },
    modules: [
      channelRoutes({
        pool,
        audit,
        kek,
        publicUrl: 'https://channels.lavin.test',
        connection: { baseUrls: { kavenegar: kavenegar.url } },
      }),
    ],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await kavenegar?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('SMS (Kavenegar) channel accounts (T-531)', () => {
  it('is created for polling, tested on the line and with a test SMS, then active', async () => {
    const created = await create(people.admin);
    expect(created.statusCode).toBe(201);
    const account = created.json<{ id: string; webhook_url?: string }>();
    expect(account).toMatchObject({ provider: 'kavenegar', mode: 'polling', status: 'disabled' });
    expect(account.webhook_url).toBeUndefined();

    const tested = await test(people.admin, account.id, '09121234567');
    expect(tested.json()).toMatchObject({ ok: true, version: 1, state: 'active' });
    const checks = tested.json<{ checks: { name: string; ok: boolean }[] }>().checks;
    expect(checks.map((check) => `${check.name}:${check.ok}`)).toEqual([
      'connect:true',
      'inbox:true',
      'text:true',
    ]);
    const active = tested.json<{ account: { status: string; capabilities: object } }>().account;
    expect(active.status).toBe('active');
    expect(active.capabilities).toMatchObject({
      text: { supported: true, verified_at: expect.any(String) },
      polling: { supported: true, verified_at: expect.any(String) },
    });
    expect(kavenegar.sent.map((sms) => sms.params['receptor'])).toEqual(['+989121234567']);
    expect(kavenegar.sent[0]?.params['sender']).toBe(line);
  });

  it('a wrong key fails the test and keeps the active version; webhook mode and bot credentials are refused', async () => {
    const id = (await create(people.admin)).json<{ id: string }>().id;
    await test(people.admin, id);
    const credentials = { api_key: BAD, line_number: line };
    expect((await update(people.admin, id, { credentials })).statusCode).toBe(200);
    const failed = await test(people.admin, id);
    expect(failed.json()).toMatchObject({ ok: false, version: 2, state: 'failed' });
    expect(failed.json<{ account: object }>().account).toMatchObject({
      status: 'active',
      version: 1,
    });

    const webhook = await update(people.admin, id, { mode: 'webhook' });
    expect(webhook.statusCode).toBe(422);
    expect(webhook.json()).toMatchObject({ code: 'MODE_NOT_SUPPORTED' });
    const bot = await update(people.admin, id, { credentials: { token: '12345:abcdefghijkl' } });
    expect(bot.statusCode).toBe(422);
    expect(bot.json()).toMatchObject({ code: 'CREDENTIALS_MISMATCH' });
    expect((await create(people.admin, 'key/../../etc')).statusCode).toBe(400);
  });

  it('viewer → 403, other tenant → 404, and the API key never leaks', async () => {
    const id = (await create(people.admin)).json<{ id: string }>().id;
    expect((await create(people.viewer)).statusCode).toBe(403);
    expect((await test(people.viewer, id)).statusCode).toBe(403);
    expect((await update(people.stranger, id, {})).statusCode).toBe(404);
    expect((await test(people.stranger, id)).statusCode).toBe(404);

    const audit = await pool.query<{ row: string }>(
      'SELECT row_to_json(a)::text AS row FROM logs.audit_event a',
    );
    const outbox = await pool.query<{ row: string }>(
      'SELECT row_to_json(o)::text AS row FROM evnt.outbox o',
    );
    expect(outbox.rows.length).toBeGreaterThanOrEqual(3);
    const everything = [...bodies, ...logs, ...[...audit.rows, ...outbox.rows].map((r) => r.row)];
    for (const key of [GOOD, BAD]) {
      expect(everything.filter((entry) => entry.includes(key))).toEqual([]);
    }
  });
});
