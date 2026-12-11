// @integration — T-501 (PRD §4, E04.F4): a P1/P2 route behind a feature flag answers 404 until the
// tenant turns the flag on through the settings API, only for that tenant; the change is versioned,
// audited and published; a public route cannot name a flag.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  CATALOG,
  featureFlag,
  isFeatureEnabled,
  kekFromBytes,
  syncDefinitions,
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
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp, type AppOptions } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

disableRyukOnWindows();
const KEY = 'feature.test.sample';
const definitions = [...CATALOG, featureFlag(KEY, 'قابلیت نمونه')];
const [tenant, otherTenant] = [randomUUID(), randomUUID()];
const issuer = await createTestIssuer();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let admin: Person;
let agent: Person;
let otherAdmin: Person;

const sample: FastifyPluginAsyncZod = async (api) => {
  api.get('/sample', { config: { permission: 'admin.settings.view', feature: KEY } }, () => ({
    ok: true,
  }));
};

function options(modules: FastifyPluginAsyncZod[]): AppOptions {
  return {
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit: createAuditStore(pool),
    readiness: {},
    issuer: issuer.issuer,
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    modules,
  };
}

function call(who: Person | undefined, request: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = request;
  const headers = { ...who?.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return app.inject({ ...rest, url: '/api/v1' + String(request.url), headers });
}

const setFlag = (value: boolean, ifMatch: string) =>
  call(admin, { method: 'PUT', url: '/admin/settings/' + KEY, payload: { value }, ifMatch });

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
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک'), ($2, 'two', 'دو')",
    [tenant, otherTenant],
  );
  await syncDefinitions(pool, definitions);
  const person = (tenantId: string, role: string) => createPerson(pool, issuer, { tenantId, role });
  [admin, agent, otherAdmin] = await Promise.all([
    person(tenant, 'system_admin'),
    person(tenant, 'sales_agent'),
    person(otherTenant, 'system_admin'),
  ]);
  const kek = kekFromBytes(Buffer.alloc(32, 7));
  const settings = settingsRoutes({ pool, audit: createAuditStore(pool), kek, definitions });
  app = await buildApp(options([settings, sample]));
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('feature flags (T-501)', () => {
  it('keeps a flagged route off until the tenant turns the flag on, for that tenant only', async () => {
    const off = await call(admin, { url: '/sample' });
    expect([off.statusCode, off.json()['code']]).toEqual([404, 'FEATURE_DISABLED']);
    expect((await setFlag(true, '"0"')).statusCode).toBe(200);
    expect((await call(admin, { url: '/sample' })).json()).toEqual({ ok: true });
    expect((await call(agent, { url: '/sample' })).json()).toMatchObject({ code: 'AUTHZ_DENIED' });
    const other = await call(otherAdmin, { url: '/sample' });
    expect([other.statusCode, other.json()['code']]).toEqual([404, 'FEATURE_DISABLED']);
    expect((await setFlag(false, '"1"')).statusCode).toBe(200);
    expect((await call(admin, { url: '/sample' })).statusCode).toBe(404);
  });

  it('records each toggle in the version history, the audit log and the outbox', async () => {
    const history = await call(admin, { url: `/admin/settings/${KEY}/versions` });
    const versions = history.json<{ version: number; status: string; value: unknown }[]>();
    expect(versions.map((entry) => [entry.version, entry.status, entry.value])).toEqual([
      [2, 'active', false],
      [1, 'superseded', true],
    ]);
    const { rows: events } = await pool.query<{ key: string }>(
      `SELECT payload->>'key' AS key FROM evnt.outbox
        WHERE tenant_id = $1 AND event_type = 'setting.changed.v1'`,
      [tenant],
    );
    expect(events).toEqual([{ key: KEY }, { key: KEY }]);
    const audited = await withClient(database.migrator, (client) =>
      client.query(
        `SELECT outcome FROM logs.audit_event
          WHERE tenant_id = $1 AND entity_type = 'setting' AND entity_id = $2`,
        [tenant, KEY],
      ),
    );
    expect(audited.rows).toEqual([{ outcome: 'success' }, { outcome: 'success' }]);
  });

  it('refuses an unauthenticated call before it reads the flag', async () => {
    const response = await call(undefined, { url: '/sample' });
    expect([response.statusCode, response.json()['code']]).toEqual([401, 'AUTHN_REQUIRED']);
  });

  it('does not start a public route that names a flag', async () => {
    const publicFlagged: FastifyPluginAsyncZod = async (api) => {
      api.get('/open', { config: { permission: 'public', feature: KEY } }, () => ({}));
    };
    await expect(buildApp(options([publicFlagged]))).rejects.toThrow(
      'a public route cannot have a feature flag',
    );
  });
});
