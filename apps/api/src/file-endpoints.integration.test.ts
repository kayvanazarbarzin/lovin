// @integration — T-349 object storage and antivirus endpoints as admin settings, on two real
// SeaweedFS: a wrong endpoint fails its test and the old store stays active; after a second
// approver activates the second store, uploads land there without a restart; clamd must answer PING.
import type { AddressInfo } from 'node:net';
import { loadAccess } from '@lavin/authz';
import { liveFileServices, objectStore } from '@lavin/files';
import { CATALOG, kekFromBytes, readFileEndpoints } from '@lavin/settings';
import {
  createPerson,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { startBoardApi, type BoardApi } from './test-support/board.ts';

disableRyukOnWindows();
const kek = kekFromBytes(Buffer.alloc(32, 9));
const PDF = Buffer.from('%PDF-1.7\nپیوست\n');
let api: BoardApi;
let second: StartedSeaweed;
let settings: FastifyInstance;
let admin: TestPerson;
let approver: TestPerson;
let card: string;

beforeAll(async () => {
  api = await startBoardApi();
  second = await startSeaweed();
  // .env names the first store and a scanner address nobody listens on.
  const clamd = { host: '127.0.0.1', port: 1, timeoutMs: 2_000 };
  const boot = { store: { ...api.seaweed, bucket: 'lavin-test' }, clamd };
  const read = () => readFileEndpoints(api.pool, kek, api.tenant);
  const live = await liveFileServices({ boot, read, ttlMs: 0 });
  if (!live) throw new Error('file services expected');
  api.files.store = live.store;
  api.files.clamd = live.clamd;
  const person = (role: string) =>
    createPerson(api.pool, api.issuer, { tenantId: api.tenant, role });
  [admin, approver] = [await person('system_admin'), await person('security_admin')];
  const audit = createAuditStore(api.pool);
  settings = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: api.issuer.issuer, audience: 'lavin-api', jwksUrl: api.issuer.issuer },
      async () => api.issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(api.pool, principal) },
    audit,
    readiness: {},
    issuer: api.issuer.issuer,
    modules: [settingsRoutes({ pool: api.pool, audit, kek, definitions: CATALOG })],
  });
  card = await api.card('ذخیره‌ساز', api.teams.a);
}, 600_000);

afterAll(async () => {
  await settings?.close();
  await second?.stop();
  await api?.stop();
});

function call(who: TestPerson, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const headers = { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return settings.inject({ ...rest, url: `/api/v1${String(options.url)}`, headers });
}
const change = (key: string, value: unknown, ifMatch: string, who = admin) =>
  call(who, { method: 'PUT', url: `/admin/settings/${key}`, payload: { value }, ifMatch });
const approve = (key: string, version: number) =>
  call(approver, { method: 'POST', url: `/admin/settings/${key}/approve`, payload: { version } });
const test = (key: string, value: unknown) =>
  call(admin, { method: 'POST', url: `/admin/settings/${key}/test`, payload: { value } });

async function upload() {
  const stored = await api.app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${card}/attachments?file_name=a.pdf`,
    headers: { ...api.people.lead.headers, 'content-type': 'application/pdf' },
    payload: PDF,
  });
  expect(stored.statusCode, stored.body).toBe(201);
  const { rows } = await api.pool.query<{ object_key: string }>(
    'SELECT object_key FROM task.attachment WHERE id = $1',
    [stored.json().id],
  );
  return { key: rows[0]?.object_key ?? '', body: stored.json() as { scan_status: string } };
}

const secondStore = () => objectStore({ ...second, bucket: 'lavin-two' });
const firstStore = () => objectStore({ ...api.seaweed, bucket: 'lavin-test' });
const storage = (endpoint: string, secret = 'files.s3_second') => ({
  endpoint,
  bucket: 'lavin-two',
  access_key: second.accessKeyId,
  secret_key_secret: secret,
});

describe('T-349 file endpoints in settings', () => {
  it('a wrong endpoint or a missing secret fails the test; the .env store stays active', async () => {
    const stored = await call(admin, {
      method: 'PUT',
      url: '/admin/secrets/files.s3_second',
      payload: { value: second.secretAccessKey },
    });
    expect(stored.statusCode).toBe(200);
    expect(stored.body).not.toContain(second.secretAccessKey);
    const wrong = await change('files.storage', storage('http://127.0.0.1:1'), '"0"');
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json()).toMatchObject({ code: 'SETTING_TEST_FAILED' });
    expect((await test('files.storage', storage(second.endpoint, 'files.none'))).json()).toEqual({
      ok: false,
      reason: 'secret_missing',
    });
    const { key } = await upload();
    expect((await firstStore().get(key)).equals(PDF)).toBe(true);
  });

  it('a manager without admin.integrations.manage is refused', async () => {
    const denied = await change('files.storage', storage(second.endpoint), '"0"', api.people.lead);
    expect(denied.statusCode).toBe(403);
  });

  it('after a second approver activates the second store, uploads land there', async () => {
    expect((await test('files.storage', storage(second.endpoint))).json()).toEqual({ ok: true });
    const pending = await change('files.storage', storage(second.endpoint), '"0"');
    expect(pending.statusCode, pending.body).toBe(202);
    const { version } = pending.json() as { version: number };
    const before = await upload();
    expect((await firstStore().get(before.key)).equals(PDF)).toBe(true);
    expect((await approve('files.storage', version)).json()).toMatchObject({ status: 'active' });
    const after = await upload();
    expect((await secondStore().get(after.key)).equals(PDF)).toBe(true);
    await expect(firstStore().get(after.key)).rejects.toThrow();
  });

  it('antivirus endpoint: clamd must answer PING; the active address is used for scans', async () => {
    const stub = { host: '127.0.0.1', port: (api.clamd.address() as AddressInfo).port };
    const closed = { host: '127.0.0.1', port: 1 };
    expect((await test('files.antivirus_endpoint', closed)).json()).toEqual({
      ok: false,
      reason: 'clamd_unreachable',
    });
    await api.setting('files.antivirus', 'clamav');
    expect((await upload()).body.scan_status).toBe('pending');
    const pending = await change('files.antivirus_endpoint', stub, '"0"');
    expect(pending.statusCode, pending.body).toBe(202);
    const { version } = pending.json() as { version: number };
    expect((await approve('files.antivirus_endpoint', version)).statusCode).toBe(200);
    expect((await upload()).body.scan_status).toBe('clean');
    await api.setting('files.antivirus', 'off');
  });
});
