// @integration — T-519 `POST /content/covers` on a migrated DB with the real permission matrix and
// `feature.content.media` on: a unit-A content creator queues one cover job whose palette check
// flags an off-palette title colour; an analyst (no `content.asset.upload`) gets 403; a unit-B
// creator cannot use unit A's template and image (404, nothing queued); an audio background is 422.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { CATALOG, isFeatureEnabled, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { contentRoutes } from './modules/content/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const ids = { a: '', b: '', template: '', image: '', audio: '' };
const people: Record<'creatorA' | 'creatorB' | 'analyst' | 'approver', TestPerson> = {} as never;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function asset(kind: string, title: string) {
  const id = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [tenant, ids.a, kind, title, people.creatorA.id],
  );
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'f', 'png', 'image/png', 10, 'clean', $4)`,
    [tenant, id, `${tenant}/assets/${randomUUID()}`, people.creatorA.id],
  );
  return id;
}

async function seedBrand() {
  const brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, ids.a],
  );
  const sections = { colours: [{ hex: '#FFFFFF', name: 'سفید' }], logo_asset_id: null };
  await pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [tenant, ids.a, brand, sections, people.creatorA.id, people.approver.id],
  );
  ids.template = await one(
    `INSERT INTO cntn.template (tenant_id, business_unit_id, brand_id, kind, name)
     VALUES ($1, $2, $3, 'post', 'جلد') RETURNING id`,
    [tenant, ids.a, brand],
  );
  const layout = { background: '#000000', text_color: '#ffffff', accent: '#ffffff' };
  await pool.query(
    `INSERT INTO cntn.template_version (template_id, number, tenant_id, layout, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [ids.template, tenant, { ...layout, font_size: 48, align: 'start' }, people.creatorA.id],
  );
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cv', 'جلد')", [tenant]);
  const unit = (name: string) =>
    one('INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id', [
      tenant,
      name,
    ]);
  ids.a = await unit('واحد الف');
  ids.b = await unit('واحد ب');
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.creatorA = await person('content_creator', ids.a);
  people.creatorB = await person('content_creator', ids.b);
  people.analyst = await person('analyst', ids.a);
  people.approver = await person('brand_approver', ids.a);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.media', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, people.creatorA.id],
  );
  await seedBrand();
  ids.image = await asset('image', 'عکس');
  ids.audio = await asset('audio', 'صدا');
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await syncDefinitions(pool, CATALOG);
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [contentRoutes({ pool, audit })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const cover = (who: TestPerson, background = ids.image) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/content/covers',
    headers: who.headers,
    payload: {
      template_id: ids.template,
      background_asset_id: background,
      layers: [{ role: 'title', text: 'حراج', color: '#FF00FF' }],
      logo: true,
      sizes: ['post', 'thumbnail'],
    },
  });

const jobs = async () =>
  Number(
    (await pool.query('SELECT count(*) AS n FROM cntn.media_job WHERE tenant_id = $1', [tenant]))
      .rows[0]?.n,
  );

describe('POST /content/covers', () => {
  it('queues one cover job for a unit creator and flags the off-palette colour', async () => {
    const response = await cover(people.creatorA);
    expect(response.statusCode).toBe(202);
    const body = response.json<{ params: { checks: unknown[]; sizes: unknown[] } }>();
    expect(body.params.checks).toContainEqual({
      key: 'palette',
      status: 'fail',
      reasons: [{ code: 'off_palette', value: '#ff00ff' }],
    });
    expect(body.params.sizes).toContainEqual(
      expect.objectContaining({ name: 'thumbnail', width: 1280, height: 720 }),
    );
    expect(await jobs()).toBe(1);
  });

  it('refuses an analyst (403) and another unit (404) without queueing', async () => {
    expect((await cover(people.analyst)).statusCode).toBe(403);
    expect((await cover(people.creatorB)).statusCode).toBe(404);
    expect(await jobs()).toBe(1);
  });

  it('refuses an audio background', async () => {
    const response = await cover(people.creatorA, ids.audio);
    expect(response.statusCode).toBe(422);
    expect(response.json<{ code: string }>().code).toBe('COVER_BACKGROUND_NOT_IMAGE');
  });
});
