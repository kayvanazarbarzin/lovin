// @integration — T-342 UI language on a migrated DB, through the login authorizer (identity sync
// runs on every request): GET /me resolves user choice → tenant `org.locale` → fa; PUT /me/locale
// changes only the caller's own profile, is audited, and survives the identity sync.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { activateVersion, CATALOG, insertVersion, settingRef } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { localeRoutes, loginAuthorizer, userLocale } from './modules/orgs/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let people: Record<'ana' | 'bob', TestPerson>;
let setTenantLocale: (value: string) => Promise<void>;
let stop: () => Promise<void>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lc', 'زبان')", [tenant]);
  const person = () => createPerson(pool, issuer, { tenantId: tenant, role: 'viewer' });
  people = { ana: await person(), bob: await person() };
  const definition = CATALOG.find((item) => item.key === 'org.locale');
  if (!definition) throw new Error('org.locale missing from the catalog');
  setTenantLocale = (value) =>
    withClient(started.database.app, async (tx) => {
      const ref = settingRef(definition, tenant, 'prod');
      const version = await insertVersion(tx, ref, {
        value,
        actorId: people.ana.id,
        status: 'draft',
      });
      await activateVersion(tx, ref, version.id, { from: 'draft', replaced: 'superseded' });
    });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: loginAuthorizer(pool, {
      access: async (principal, beforeLoad) => {
        await beforeLoad?.();
        return loadAccess(pool, principal);
      },
      invalidate: async () => undefined,
    }),
    audit,
    readiness: {},
    issuer: issuer.issuer,
    resolveLocale: (access) => userLocale(pool, access),
    modules: [localeRoutes({ pool, audit })],
  });
  stop = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await stop?.();
});

const me = async (who: TestPerson) =>
  (await app.inject({ method: 'GET', url: '/api/v1/me', headers: who.headers })).json<{
    locale: string;
  }>().locale;
const choose = (who: TestPerson, payload: object) =>
  app.inject({ method: 'PUT', url: '/api/v1/me/locale', headers: who.headers, payload });

describe('T-342 UI language', () => {
  it('falls back to Persian, then follows the tenant default', async () => {
    expect(await me(people.ana)).toBe('fa');
    await setTenantLocale('en');
    expect(await me(people.ana)).toBe('en');
    expect(await me(people.bob)).toBe('en');
  });

  it("keeps a user's own choice over the tenant default, for that user only", async () => {
    const chosen = await choose(people.ana, { locale: 'fa' });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json()).toEqual({ locale: 'fa' });
    expect(await me(people.ana)).toBe('fa');
    expect(await me(people.bob)).toBe('en');
    const { rows } = await pool.query(
      `SELECT actor_id FROM logs.audit_event WHERE action = 'iam.locale.change' AND entity_id = $1`,
      [people.ana.id],
    );
    expect(rows).toEqual([{ actor_id: people.ana.id }]);
  });

  it('cannot target another user or an unknown language', async () => {
    expect((await choose(people.ana, { locale: 'en', user_id: people.bob.id })).statusCode).toBe(
      400,
    );
    expect((await choose(people.ana, { locale: 'de' })).statusCode).toBe(400);
    const { rows } = await pool.query('SELECT ui_locale FROM orgs.user_profile WHERE id = $1', [
      people.bob.id,
    ]);
    expect(rows).toEqual([{ ui_locale: null }]);
  });
});
