// @integration — settings control plane on a migrated database with the real permission matrix:
// AT-14 at settings level, dual approval, rollback, and write-only secrets (no value in any
// response, log line, audit row or outbox payload).
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Writable } from 'node:stream';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  CATALOG,
  kekFromBytes,
  readSecret,
  syncDefinitions,
  type SettingDefinition,
} from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson as Person,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const issuer = await createTestIssuer();
const kek = kekFromBytes(randomBytes(32));
const SECRET = 'Bale-' + randomBytes(12).toString('hex');
const definitions: SettingDefinition[] = [
  ...CATALOG,
  {
    key: 'channels.bale_api_url',
    valueType: 'url',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    testAction: 'channels.test_connection',
    requiredPermission: 'admin.settings.change',
    labelFa: 'نشانی API بله',
  },
  {
    key: 'channels.bale_token_ref',
    valueType: 'secret_ref',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'توکن بله',
  },
];
const logs: string[] = [];
const bodies: string[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let people: Record<'system' | 'security' | 'superAdmin' | 'marketing', Person>;

function person(role: string, where: { tenantId?: string; team?: string } = {}) {
  const scope = where.team ? { scope: { type: 'team' as const, id: where.team } } : {};
  return createPerson(pool, issuer, { tenantId: where.tenantId ?? tenant, role, ...scope });
}

async function call(who: Person, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const response = await app.inject({
    ...rest,
    url: '/api/v1' + String(options.url),
    headers: { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) },
  });
  bodies.push(response.body);
  return response;
}

const change = (who: Person, key: string, value: unknown, ifMatch: string) =>
  call(who, { method: 'PUT', url: '/admin/settings/' + key, payload: { value }, ifMatch });

async function listed(who: Person, key: string) {
  const response = await call(who, { url: '/admin/settings?namespace=' + key.split('.')[0] });
  return (response.json() as { key: string; value: unknown; version: number }[]).find(
    (item) => item.key === key,
  );
}

async function statuses(key: string) {
  const { rows } = await pool.query<{ version: number; status: string }>(
    'SELECT version, status FROM conf.value WHERE key = $1 ORDER BY version',
    [key],
  );
  return rows.map((row) => `${row.version}:${row.status}`);
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک')", [tenant]);
  await syncDefinitions(pool, definitions);
  people = {
    system: await person('system_admin'),
    security: await person('security_admin'),
    superAdmin: await person('super_admin'),
    marketing: await person('marketing_manager'),
  };
  const audit = createAuditStore(pool);
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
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
      settingsRoutes({
        pool,
        audit,
        kek,
        definitions,
        testActions: {
          'channels.test_connection': async ({ value }) =>
            String(value).includes('unreachable')
              ? { ok: false, reason: 'connection_refused' }
              : { ok: true },
        },
      }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('settings control plane', () => {
  it('AT-14: a failed connection test keeps the active version and is audited', async () => {
    const key = 'channels.bale_api_url';
    const first = await change(people.system, key, 'https://tapi.bale.ai', '"0"');
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ key, version: 1, status: 'active' });
    const failed = await change(people.system, key, 'https://unreachable.test', '"1"');
    expect(failed.statusCode).toBe(422);
    expect(failed.json()).toMatchObject({
      code: 'SETTING_TEST_FAILED',
      detail: 'connection_refused',
    });
    expect(await listed(people.system, key)).toMatchObject({
      value: 'https://tapi.bale.ai',
      version: 1,
    });
    expect(await statuses(key)).toEqual(['1:active', '2:failed']);
    const audit = await pool.query(
      `SELECT outcome, changes FROM logs.audit_event
        WHERE entity_type = 'setting' AND entity_id = $1 ORDER BY seq`,
      [key],
    );
    expect(audit.rows).toEqual([
      { outcome: 'success', changes: { version: 1, status: 'testing' } },
      { outcome: 'success', changes: { version: 1, status: 'active' } },
      { outcome: 'success', changes: { version: 2, status: 'testing' } },
      { outcome: 'error', changes: { version: 2, status: 'failed' } },
    ]);
    const events = await pool.query(
      "SELECT payload FROM evnt.outbox WHERE event_type = 'setting.changed.v1'",
    );
    expect(events.rows.map((row) => row.payload.key)).toEqual([key]);
  });

  it('refuses a stale If-Match and rolls back to a once-active version', async () => {
    const key = 'org.locale';
    expect((await change(people.system, key, 'en', '"0"')).statusCode).toBe(200);
    expect((await change(people.system, key, 'fa', '"0"')).statusCode).toBe(412);
    expect((await change(people.system, key, 'de', '"1"')).statusCode).toBe(422);
    expect((await change(people.system, key, 'fa', '"1"')).statusCode).toBe(200);
    const back = await call(people.system, {
      method: 'POST',
      url: `/admin/settings/${key}/rollback`,
      payload: { to_version: 1 },
    });
    expect(back.json()).toEqual({ key, version: 3, status: 'active' });
    expect(await listed(people.system, key)).toMatchObject({ value: 'en', version: 3 });
    expect(await statuses(key)).toEqual(['1:superseded', '2:rolled_back', '3:active']);
  });

  it('critical change needs a second approver with approval authority', async () => {
    const key = 'ops.public_base_url';
    const proposed = await change(people.system, key, 'https://crm.lavin.test', '"0"');
    expect(proposed.statusCode).toBe(202);
    expect(await listed(people.system, key)).toMatchObject({ value: null, version: 0 });
    const approve = (who: Person) =>
      call(who, { method: 'POST', url: `/admin/settings/${key}/approve`, payload: { version: 1 } });
    const self = await approve(people.system);
    expect(self.statusCode).toBe(403);
    const denial = await pool.query(
      "SELECT outcome FROM logs.audit_event WHERE correlation_id = $1 AND outcome = 'denied'",
      [self.json().correlation_id],
    );
    expect(denial.rowCount).toBe(1);
    const approved = await approve(people.security);
    expect(approved.json()).toEqual({ key, version: 1, status: 'active' });
    expect(await listed(people.system, key)).toMatchObject({ value: 'https://crm.lavin.test' });
    expect((await approve(people.superAdmin)).statusCode).toBe(404);
  });

  it('remote LLM provider needs DLP review and a second approver (T-302)', async () => {
    const key = 'ai.remote_provider';
    const value = { enabled: true, dlp_approved: true, base_url: 'https://llm.example.test/v1' };
    const noDlp = await change(people.superAdmin, key, { ...value, dlp_approved: false }, '"0"');
    expect(noDlp.statusCode).toBe(422);
    expect((await change(people.system, key, value, '"0"')).statusCode).toBe(403);
    expect((await change(people.superAdmin, key, value, '"0"')).statusCode).toBe(202);
    const approve = (who: Person) =>
      call(who, { method: 'POST', url: `/admin/settings/${key}/approve`, payload: { version: 1 } });
    const self = await approve(people.superAdmin);
    expect(self.statusCode).toBe(403);
    expect(self.json()).toMatchObject({ code: 'SECOND_APPROVER_REQUIRED' });
    expect(await approve(people.security)).toMatchObject({ statusCode: 200 });
    const row = await pool.query(
      "SELECT actor_id <> approved_by AS two_people FROM conf.value WHERE key = $1 AND status = 'active'",
      [key],
    );
    expect(row.rows).toEqual([{ two_people: true }]);
  });

  it('rejects callers without tenant-wide settings rights and isolates tenants', async () => {
    expect((await call(people.marketing, { url: '/admin/settings' })).statusCode).toBe(403);
    const teamAdmin = await person('system_admin', { team: randomUUID() });
    expect((await call(teamAdmin, { url: '/admin/settings' })).statusCode).toBe(403);
    expect((await change(teamAdmin, 'org.locale', 'fa', '"3"')).statusCode).toBe(403);
    const other = randomUUID();
    await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'two', 'دو')", [other]);
    const foreignAdmin = await person('system_admin', { tenantId: other });
    expect(await listed(foreignAdmin, 'org.locale')).toMatchObject({ value: 'fa', version: 0 });
    expect((await change(people.security, 'org.locale', 'en', '"3"')).statusCode).toBe(403);
    expect((await change(people.system, 'org.unknown', 'x', '"0"')).statusCode).toBe(404);
  });

  it('secrets are write-only: no response, log, audit row or event carries the value', async () => {
    const put = (who: Person) =>
      call(who, {
        method: 'PUT',
        url: '/admin/secrets/channels.bale_token',
        payload: { value: SECRET },
      });
    const stored = await put(people.system);
    expect(stored.statusCode).toBe(200);
    expect(stored.json()).toEqual({
      fingerprint: expect.stringMatching(/^hmac:[0-9a-f]{16}$/),
      rotated_at: expect.any(String),
    });
    expect((await put(people.marketing)).statusCode).toBe(403);
    expect(
      (await change(people.system, 'channels.bale_token_ref', 'channels.bale_token', '"0"'))
        .statusCode,
    ).toBe(200);
    expect(await listed(people.system, 'channels.bale_token_ref')).toMatchObject({
      value: stored.json().fingerprint,
    });
    await call(people.system, { url: '/admin/settings?access_token=' + SECRET });
    const address = { tenantId: tenant, name: 'channels.bale_token' };
    expect(await readSecret(pool, kek, address)).toBe(SECRET);
    const stores = await pool.query(
      `SELECT (SELECT string_agg(changes::text || action, ' ') FROM logs.audit_event) AS audit,
              (SELECT string_agg(payload::text, ' ') FROM evnt.outbox) AS events,
              (SELECT string_agg(encode(ciphertext, 'escape'), ' ') FROM conf.secret_ref) AS sealed`,
    );
    for (const text of [...bodies, ...logs, ...Object.values(stores.rows[0] ?? {})]) {
      expect(String(text)).not.toContain(SECRET);
    }
    expect(logs.join('')).toContain('access_token=%5BREDACTED%5D');
  });
});
