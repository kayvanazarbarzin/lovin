// @integration — T-344 UI text overrides on a migrated DB: a system admin replaces "خانه" with
// "صفحه اصلی" and the next GET /translations/fa (what the web reads on every page load) returns it
// with no restart; placeholders must match the default (422); no grant → 403; the other tenant is
// unchanged; DELETE goes back to the bundle text; the event clears another process's cache.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { createEvent } from '@lavin/events';
import { translator } from '@lavin/i18n';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  createTranslationCache,
  onTranslationsChanged,
  translationRoutes,
} from './modules/translations/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const otherTenant = randomUUID();
let pool: pg.Pool;
let app: FastifyInstance;
let people: Record<'admin' | 'viewer' | 'otherAdmin' | 'otherViewer', TestPerson>;
let stop: () => Promise<void>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  for (const [id, slug] of [
    [tenant, 'tr1'],
    [otherTenant, 'tr2'],
  ]) {
    await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, 'ترجمه')", [
      id,
      slug,
    ]);
  }
  const person = (tenantId: string, role: string) => createPerson(pool, issuer, { tenantId, role });
  people = {
    admin: await person(tenant, 'system_admin'),
    viewer: await person(tenant, 'viewer'),
    otherAdmin: await person(otherTenant, 'system_admin'),
    otherViewer: await person(otherTenant, 'viewer'),
  };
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
    modules: [translationRoutes({ pool, audit, cache: createTranslationCache(pool) })],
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

function call(who: TestPerson, options: InjectOptions & { ifMatch?: number }) {
  const { ifMatch, ...rest } = options;
  return app.inject({
    ...rest,
    url: '/api/v1' + String(options.url),
    headers: { ...who.headers, ...(ifMatch === undefined ? {} : { 'if-match': `"${ifMatch}"` }) },
  });
}
const pageTexts = async (who: TestPerson) =>
  (await call(who, { url: '/translations/fa' })).json<Record<string, string>>();
const save = (who: TestPerson, key: string, text: string, ifMatch: number) =>
  call(who, { method: 'PUT', url: `/admin/translations/fa/${key}`, payload: { text }, ifMatch });
const revert = (who: TestPerson, key: string, ifMatch: number) =>
  call(who, { method: 'DELETE', url: `/admin/translations/fa/${key}`, ifMatch });
const listed = async (who: TestPerson, q: string) =>
  (await call(who, { url: `/admin/translations?q=${encodeURIComponent(q)}` })).json<{
    items: { key: string; fa: { default: string; override: string | null; version: number } }[];
  }>().items;

describe('T-344 translation overrides', () => {
  it('shows a Persian nav label override on the next page load, audited with an event', async () => {
    expect(await pageTexts(people.viewer)).toEqual({}); // warms the cache
    const before = (await listed(people.admin, 'خانه')).find((item) => item.key === 'nav.home');
    expect(before?.fa).toEqual({ default: 'خانه', override: null, version: 0 });

    const saved = await save(people.admin, 'nav.home', 'صفحه اصلي', 0);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ locale: 'fa', key: 'nav.home', text: 'صفحه اصلی', version: 1 });

    const texts = await pageTexts(people.viewer);
    expect(texts).toEqual({ 'nav.home': 'صفحه اصلی' });
    expect(translator('fa', texts)('nav.home')).toBe('صفحه اصلی');
    const audit = await pool.query(
      `SELECT actor_id FROM logs.audit_event WHERE action = 'i18n.translation.change' AND tenant_id = $1`,
      [tenant],
    );
    expect(audit.rows).toEqual([{ actor_id: people.admin.id }]);
    const events = await pool.query(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'i18n.translations.changed.v1' AND tenant_id = $1`,
      [tenant],
    );
    expect(events.rows).toEqual([{ payload: { locale: 'fa', key: 'nav.home', overridden: true } }]);
  });

  it('refuses text whose placeholders differ from the default (422)', async () => {
    const missing = await save(people.admin, 'home.greeting', 'خوش آمدید', 0);
    expect(missing.statusCode).toBe(422);
    expect(missing.json()).toMatchObject({ code: 'PLACEHOLDER_MISMATCH', detail: '{name}' });
    const extra = await save(people.admin, 'home.greeting', 'درود {name} {count}', 0);
    expect(extra.statusCode).toBe(422);
    expect((await save(people.admin, 'home.greeting', 'درود {name}', 0)).statusCode).toBe(200);
    expect((await save(people.admin, 'no.such.key', 'متن', 0)).statusCode).toBe(404);
  });

  it('refuses every admin route without admin.settings.change (403)', async () => {
    expect((await call(people.viewer, { url: '/admin/translations' })).statusCode).toBe(403);
    expect((await save(people.viewer, 'nav.home', 'بی‌اجازه', 1)).statusCode).toBe(403);
    expect((await revert(people.viewer, 'nav.home', 1)).statusCode).toBe(403);
    expect((await pageTexts(people.viewer))['nav.home']).toBe('صفحه اصلی');
  });

  it('leaves the other tenant on the default texts', async () => {
    expect(await pageTexts(people.otherViewer)).toEqual({});
    const item = (await listed(people.otherAdmin, 'nav.home')).find((i) => i.key === 'nav.home');
    expect(item?.fa.override).toBeNull();
    // A version of tenant one means nothing here: no row → conflict, not an overwrite.
    expect((await save(people.otherAdmin, 'nav.home', 'خانهٔ دیگر', 1)).statusCode).toBe(412);
  });

  it('goes back to the default on DELETE and refuses a stale version', async () => {
    expect((await revert(people.admin, 'nav.home', 0)).statusCode).toBe(412);
    const reverted = await revert(people.admin, 'nav.home', 1);
    expect(reverted.json()).toEqual({ locale: 'fa', key: 'nav.home', text: null, version: 2 });
    expect((await pageTexts(people.viewer))['nav.home']).toBeUndefined();
    expect(translator('fa', await pageTexts(people.viewer))('nav.home')).toBe('خانه');
    expect((await save(people.admin, 'nav.home', 'صفحه اصلی', 1)).statusCode).toBe(412);
    expect((await revert(people.admin, 'nav.boards', 0)).statusCode).toBe(404);
  });

  it('clears the cache of another API process on i18n.translations.changed.v1', async () => {
    const elsewhere = createTranslationCache(pool);
    expect((await elsewhere.overrides(tenant, 'fa'))['nav.home']).toBeUndefined();
    expect((await save(people.admin, 'nav.home', 'پیشخوان', 2)).statusCode).toBe(200);
    expect((await elsewhere.overrides(tenant, 'fa'))['nav.home']).toBeUndefined(); // stale
    const event = createEvent({
      tenant_id: tenant,
      event_type: 'i18n.translations.changed.v1',
      schema_version: 1,
      aggregate_type: 'translation_set',
      aggregate_id: tenant,
      aggregate_version: 3,
      correlation_id: randomUUID(),
      actor: { type: 'user', id: people.admin.id },
      payload: { locale: 'fa', key: 'nav.home', overridden: true },
    });
    await onTranslationsChanged(elsewhere)(event, pool as unknown as pg.PoolClient);
    expect((await elsewhere.overrides(tenant, 'fa'))['nav.home']).toBe('پیشخوان');
  });
});
