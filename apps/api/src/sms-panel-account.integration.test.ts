// @integration — T-531 on a migrated database with the real permission matrix and a local SMS panel
// stand-in: an admin-defined panel (`sms_http`) is created from a ready template, its mode taken from
// the template (webhook for Melipayamak with a webhook URL, polling for SMS.ir without), tested
// before it becomes active; URLs that are not https to a public address are refused (422), a
// definition without its secrets is invalid (400), a viewer is denied, another tenant sees nothing,
// and the panel's secrets appear in no response, log line, audit row or outbox payload.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes, SMS_PRESETS, type SmsPresetId } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSmsPanel,
  type SmsPanelStandIn,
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
const SECRETS = {
  api_key: randomBytes(20).toString('hex'),
  username: 'lavin-sms',
  password: randomBytes(16).toString('hex'),
};
const logs: string[] = [];
const bodies: string[] = [];
let database: Awaited<ReturnType<typeof startMigratedDatabase>>['database'];
let pool: pg.Pool;
let app: FastifyInstance;
let panel: SmsPanelStandIn;
let people: Record<'admin' | 'viewer' | 'stranger', Person>;

/** A ready template pointed at `origin` (the stand-in by default), with its secrets and a line. */
function definition(id: SmsPresetId, origin?: string) {
  const preset = SMS_PRESETS[id];
  const text = JSON.stringify(preset.template).replace(
    /https:\/\/[a-z0-9.-]+/g,
    origin ?? panel.url,
  );
  const secrets = Object.fromEntries(preset.secrets.map((name) => [name, SECRETS[name]]));
  return { ...(JSON.parse(text) as object), preset: id, secrets, line: '30001234' };
}

async function call(who: Person, options: InjectOptions) {
  const response = await app.inject({
    ...options,
    url: '/api/v1' + String(options.url),
    headers: who.headers,
  });
  bodies.push(response.body);
  return response;
}

const create = (who: Person, credentials: object) =>
  call(who, {
    method: 'POST',
    url: '/channels/accounts',
    payload: { provider: 'sms_http', display_name: 'پنل پیامک', credentials },
  });
const update = (who: Person, id: string, payload: object) =>
  call(who, {
    method: 'PUT',
    url: `/channels/accounts/${id}`,
    payload: { display_name: 'پنل پیامک', ...payload },
  });
const test = (who: Person, id: string, recipient?: string) =>
  call(who, {
    method: 'POST',
    url: `/channels/accounts/${id}/test`,
    payload: recipient ? { test_recipient: recipient } : {},
  });
const checksOf = (response: { json: <T>() => T }) =>
  response
    .json<{ checks: { name: string; ok: boolean }[] }>()
    .checks.map((check) => `${check.name}:${check.ok}`);

function programPanel() {
  panel.on('POST /api/SendSMS/SendSMS', { json: { Value: '4511', RetStatus: 1 } });
  panel.on('POST /api/SendSMS/GetCredit', { json: { Value: '1200', RetStatus: 1 } });
  panel.on('GET /v1/credit', { json: { status: 1, data: 165.3 } });
  panel.on('GET /v1/receive/live', { json: { status: 1, data: [] } });
  panel.on('POST /v1/send/bulk', { json: { status: 1, data: { messageIds: [86522023] } } });
}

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
  panel = await startSmsPanel();
  programPanel();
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
        connection: { internalHosts: [panel.host] },
      }),
    ],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await panel?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('admin-defined SMS panel accounts (T-531)', () => {
  it('Melipayamak: webhook mode with a webhook URL; tested with a real SMS, then active', async () => {
    const created = await create(people.admin, definition('payamak_panel'));
    expect(created.statusCode).toBe(201);
    const account = created.json<{ id: string; webhook_url?: string }>();
    expect(account).toMatchObject({ provider: 'sms_http', mode: 'webhook', status: 'disabled' });
    expect(account.webhook_url).toMatch(
      /^https:\/\/channels\.lavin\.test\/api\/v1\/channels\/sms_http\/webhook\/[\w-]{43}$/,
    );
    const tested = await test(people.admin, account.id, '09121234567');
    expect(tested.json()).toMatchObject({ ok: true, version: 1, state: 'active' });
    expect(checksOf(tested)).toEqual(['connect:true', 'text:true']);
    const sent = panel.requests.filter((seen) => seen.path.endsWith('/SendSMS'));
    expect(Object.fromEntries(new URLSearchParams(sent.at(-1)?.body))).toMatchObject({
      username: SECRETS.username,
      password: SECRETS.password,
      to: '09121234567',
      from: '30001234',
    });
  });

  it('SMS.ir: polling mode without a webhook URL; the test reads the inbox', async () => {
    const created = await create(people.admin, definition('smsir'));
    const account = created.json<{ id: string; webhook_url?: string }>();
    expect(account).toMatchObject({ mode: 'polling' });
    expect(account.webhook_url).toBeUndefined();
    const tested = await test(people.admin, account.id);
    expect(checksOf(tested)).toEqual(['connect:true', 'inbox:true']);
    expect(tested.json<{ account: { capabilities: object } }>().account.capabilities).toMatchObject(
      {
        polling: { supported: true, verified_at: expect.any(String) },
      },
    );
  });

  it('refuses http, private and unknown addresses, missing secrets and a conflicting mode', async () => {
    for (const origin of ['http://panel.example', 'https://10.0.0.5', 'https://localhost']) {
      const refused = await create(people.admin, definition('smsir', origin));
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toMatchObject({ code: 'URL_NOT_ALLOWED' });
    }
    const withoutKey = { ...definition('smsir'), secrets: {} };
    expect((await create(people.admin, withoutKey)).statusCode).toBe(400);

    const id = (await create(people.admin, definition('payamak_panel'))).json<{ id: string }>().id;
    expect((await update(people.admin, id, { credentials: withoutKey })).statusCode).toBe(400);
    const mode = await update(people.admin, id, { mode: 'polling' });
    expect(mode.json()).toMatchObject({ code: 'MODE_NOT_SUPPORTED' });
    const kavenegar = await update(people.admin, id, {
      credentials: { api_key: SECRETS.api_key, line_number: '30001234' },
    });
    expect(kavenegar.json()).toMatchObject({ code: 'CREDENTIALS_MISMATCH' });
    const moved = await update(people.admin, id, {
      credentials: definition('smsir', 'http://panel.example'),
    });
    expect(moved.json()).toMatchObject({ code: 'URL_NOT_ALLOWED' });
    const polling = await update(people.admin, id, { credentials: definition('smsir') });
    expect(polling.statusCode).toBe(200);
    expect(polling.json()).toMatchObject({ pending_version: 2 });
  });

  it('viewer → 403, other tenant → 404, and the panel secrets never leak', async () => {
    const id = (await create(people.admin, definition('smsir'))).json<{ id: string }>().id;
    expect((await create(people.viewer, definition('smsir'))).statusCode).toBe(403);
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
    for (const secret of [SECRETS.api_key, SECRETS.password])
      expect(everything.filter((entry) => entry.includes(secret))).toEqual([]);
  });
});
