// @integration — T-314 asset library on real SeaweedFS with the clamd stand-in: an EICAR upload is
// refused and nothing is stored; pixel size and tags are kept and filterable; downloads are signed
// URLs of 5 minutes that the store stops honouring after expiry; an expired licence makes the asset
// unusable for new drafts; delete needs `content.asset.delete`; other units see 404 + audit.
import { randomUUID } from 'node:crypto';
import type { AddressInfo, Server } from 'node:net';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { activateVersion, CATALOG, insertVersion, settingRef } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { assetUse, contentRoutes } from './modules/content/index.ts';
import { startClamdStub } from './test-support/clamd.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const units = { a: '', b: '' };
const people: Record<'managerA' | 'creatorA' | 'managerB' | 'admin', TestPerson> = {} as never;
let pool: pg.Pool;
let store: ObjectStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let stop: () => Promise<void>;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'as', 'دارایی')", [
    tenant,
  ]);
  for (const key of ['a', 'b'] as const) {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenant, `واحد ${key}`],
    );
    units[key] = String(rows[0]?.id);
  }
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await person('marketing_manager', units.a);
  people.creatorA = await person('content_creator', units.a);
  people.managerB = await person('marketing_manager', units.b);
  people.admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seed(issuer);
  const seaweed = await startSeaweed();
  store = objectStore({ ...seaweed, bucket: 'lavin-test' });
  await store.ensureBucket();
  const clamd: Server = await startClamdStub();
  const files = {
    store,
    clamd: { host: '127.0.0.1', port: (clamd.address() as AddressInfo).port, timeoutMs: 2_000 },
  };
  const setting = async (key: string, value: unknown) => {
    const definition = CATALOG.find((item) => item.key === key);
    if (!definition) throw new Error(`unknown setting ${key}`);
    const ref = settingRef(definition, tenant, 'prod');
    await withClient(started.database.app, async (tx) => {
      const version = await insertVersion(tx, ref, {
        value,
        actorId: people.managerA.id,
        status: 'draft',
      });
      await activateVersion(tx, ref, version.id, { from: 'draft', replaced: 'superseded' });
    });
  };
  await setting('files.allowed_types', ['png', 'jpeg', 'mp4', 'woff2']);
  await setting('files.antivirus', 'clamav');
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
    modules: [contentRoutes({ pool, audit, files })],
  });
  stop = async () => {
    await app.close();
    await pool.end();
    clamd.close();
    await seaweed.stop();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await stop?.();
});

function png(width: number, height: number, extra = '') {
  const body = Buffer.alloc(33);
  Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(body);
  body.write('IHDR', 12, 'latin1');
  body.writeUInt32BE(width, 16);
  body.writeUInt32BE(height, 20);
  return Buffer.concat([body, Buffer.from(extra, 'latin1')]);
}

const upload = (who: TestPerson, body: Buffer, query: Record<string, string>, type = 'image/png') =>
  app.inject({
    method: 'POST',
    url: `/api/v1/assets?${new URLSearchParams({ business_unit_id: units.a, file_name: 'x.png', ...query })}`,
    headers: { ...who.headers, 'content-type': type },
    payload: body,
  });
const call = (who: TestPerson, method: 'GET' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

describe('T-314 asset library', () => {
  let story = '';

  it('refuses an infected upload (EICAR) and stores nothing', async () => {
    const infected = await upload(people.creatorA, png(10, 10, 'EICAR'), { title: 'آلوده' });
    expect(infected.statusCode).toBe(422);
    expect(infected.json()).toMatchObject({ code: 'FILE_INFECTED' });
    const { rows } = await pool.query('SELECT 1 FROM cntn.asset WHERE tenant_id = $1', [tenant]);
    expect(rows).toHaveLength(0);
  });

  it('stores pixel size, aspect ratio and tags, and filters by tag', async () => {
    const stored = await upload(people.creatorA, png(1080, 1920), {
      title: 'استوری نوروز',
      tags: 'نوروز,استوري',
      usage_rights: 'استفاده داخلی',
    });
    expect(stored.statusCode).toBe(201);
    story = String(stored.json()['id']);
    expect(stored.json()).toMatchObject({ kind: 'image', tags: ['نوروز', 'استوری'], version: 1 });
    const other = await upload(people.creatorA, png(1080, 1080), { title: 'پست', tags: 'پاییز' });
    expect(other.statusCode).toBe(201);
    const listed = await call(people.managerA, 'GET', `/assets?tag=${encodeURIComponent('نوروز')}`);
    expect(listed.json()['items']).toMatchObject([
      {
        id: story,
        file: { width: 1080, height: 1920, aspect_ratio: 0.5625, scan_status: 'clean' },
      },
    ]);
    expect(
      (await upload(people.creatorA, png(1, 1), { title: 'ب', business_unit_id: units.b }))
        .statusCode,
    ).toBe(403);
    const inB = await upload(people.managerB, png(10, 10), {
      title: 'ب',
      business_unit_id: units.b,
    });
    expect(inB.statusCode).toBe(201);
    const ids = async (query: string) =>
      (await call(people.admin, 'GET', `/assets?kind=image${query}`))
        .json()
        ['items'].map((item: { id: string }) => item.id)
        .sort();
    expect(await ids('')).toEqual([story, String(other.json()['id']), inB.json()['id']].sort());
    expect(await ids(`&business_unit_id=${units.a}`)).toEqual(
      [story, String(other.json()['id'])].sort(),
    );
  });

  it('adds a version of the same kind only', async () => {
    const version = (body: Buffer, type: string) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/assets/${story}/versions?file_name=v2.jpg`,
        headers: { ...people.creatorA.headers, 'content-type': type },
        payload: body,
      });
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x09, 0x08, 0x07, 0x80,
      0x04, 0x38, 0x03, 0x01,
    ]);
    const added = await version(jpeg, 'image/jpeg');
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ current_version: 2 });
    const woff = await version(Buffer.from('wOF2\x00\x01'), 'font/woff2');
    expect(woff.json()).toMatchObject({ code: 'ASSET_KIND_MISMATCH' });
    const read = await call(people.managerA, 'GET', `/assets/${story}`);
    expect(read.json()['files'].map((file: { number: number }) => file.number)).toEqual([2, 1]);
  });

  it('issues a 5-minute signed URL that the store stops honouring once expired', async () => {
    const response = await call(people.managerA, 'GET', `/assets/${story}/url?version=1`);
    expect(response.statusCode).toBe(200);
    const url = new URL(response.json()['url']);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    const file = await fetch(url);
    expect(Buffer.from(await file.arrayBuffer()).equals(png(1080, 1920))).toBe(true);
    const { rows } = await pool.query<{ object_key: string }>(
      'SELECT object_key FROM cntn.asset_version WHERE asset_id = $1 AND number = 1',
      [story],
    );
    const short = await store.downloadUrl(String(rows[0]?.object_key), {
      fileName: 'x.png',
      seconds: 1,
    });
    await new Promise((done) => setTimeout(done, 2_500));
    expect((await fetch(short)).status).toBe(403);
    expect((await call(people.managerB, 'GET', `/assets/${story}/url`)).statusCode).toBe(404);
  });

  it('marks an expired licence and refuses the asset for new uses', async () => {
    const at = new Date();
    expect(await assetUse(pool, { tenantId: tenant, assetId: story, at })).toBe('usable');
    const read = await call(people.creatorA, 'GET', `/assets/${story}`);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/assets/${story}`,
      headers: { ...people.creatorA.headers, 'if-match': String(read.headers['etag']) },
      payload: { licence_expires_at: '2026-01-01T00:00:00+03:30' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ licence_expired: true });
    expect(await assetUse(pool, { tenantId: tenant, assetId: story, at })).toBe('licence_expired');
  });

  it('hides other units (404 + audit) and needs content.asset.delete to delete', async () => {
    const denials = async () =>
      (
        await pool.query(
          `SELECT 1 FROM logs.audit_event WHERE action = 'content.asset.view'
              AND outcome = 'denied' AND entity_id = $1 AND actor_id = $2`,
          [story, people.managerB.id],
        )
      ).rowCount;
    const before = await denials();
    expect((await call(people.managerB, 'GET', `/assets/${story}`)).statusCode).toBe(404);
    expect(await denials()).toBe(Number(before) + 1);
    expect((await call(people.creatorA, 'DELETE', `/assets/${story}`)).statusCode).toBe(403);
    expect((await call(people.managerA, 'DELETE', `/assets/${story}`)).statusCode).toBe(204);
    expect((await call(people.managerA, 'GET', `/assets/${story}`)).statusCode).toBe(404);
    expect(await assetUse(pool, { tenantId: tenant, assetId: story, at: new Date() })).toBe(
      'missing',
    );
  });
});
