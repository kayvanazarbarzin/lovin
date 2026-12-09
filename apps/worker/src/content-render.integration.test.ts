// T-317 acceptance: the template studio and renders through the real content API (migrated DB, real
// permission matrix), the worker's satori/resvg renderer and SeaweedFS. The API only queues (202 +
// job id, timed); the worker job draws and stores the files.
import { randomUUID } from 'node:crypto';
import {
  buildApp,
  contentRoutes,
  createAuditStore,
  createTokenVerifier,
  renderPendingContent,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { renderContent } from './content-render.ts';
import { migratedDatabase } from './test-support/bpm.ts';

disableRyukOnWindows();
let db: Awaited<ReturnType<typeof migratedDatabase>>;
let seaweed: StartedSeaweed;
let pool: pg.Pool;
let store: ObjectStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let tenant: string;
let brand: string;
let people: Record<'manager' | 'writer' | 'outsider', TestPerson>;

interface RenderItem {
  id: string;
  kind: string;
  status: string;
  error: string | null;
  files: { width: number; height: number }[];
}
type Body = Record<string, unknown>;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  tenant = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'tpl', 'قالب')", [tenant]);
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  const [unitA, unitB] = [await one(unit, [tenant, 'الف']), await one(unit, [tenant, 'ب'])];
  brand = await one(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, unitA, 'برند الف'],
  );
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people = {
    manager: await person('marketing_manager', unitA),
    writer: await person('content_creator', unitA),
    outsider: await person('marketing_manager', unitB),
  };
}

beforeAll(async () => {
  [db, seaweed] = await Promise.all([migratedDatabase(), startSeaweed()]);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-render' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  await seed(issuer);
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
    modules: [contentRoutes({ pool, audit, files: { store, clamd: null } })],
  });
}, 300000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await Promise.all([db?.container.stop(), seaweed?.stop()]);
}, 120000);

async function call<T = Body>(
  who: TestPerson,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  body?: object,
) {
  const headers: Record<string, string> = { ...who.headers };
  if (body) headers['content-type'] = 'application/json';
  if (method === 'PATCH') headers['if-match'] = '"1"';
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(body ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: response.statusCode, body: response.json<T>() };
}

const layout = (fontSize: number) => ({
  background: '#0f3d3e',
  text_color: '#ffffff',
  accent: '#f2a541',
  font_size: fontSize,
  align: 'start',
});

async function template(kind: string, fontSize = 48) {
  const body = { brand_id: brand, kind, name: `قالب ${kind}`, layout: layout(fontSize) };
  const created = await call(people.manager, 'POST', '/templates', body);
  expect(created.status).toBe(201);
  return String(created.body.id);
}

async function draft(blocks: { type: string; text: string }[]) {
  const body = { brand_id: brand, format: 'caption', title: 'جشنواره پاییزی', blocks };
  const created = await call(people.writer, 'POST', '/drafts', body);
  expect(created.status).toBe(201);
  return String(created.body.id);
}

async function runJobs() {
  const deps = { pool, tenantId: tenant, store, render: renderContent };
  while (await renderPendingContent(deps));
}

/** Width and height from the PNG header (IHDR). */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

it('renders a story (9:16) and a post (1:1) from one draft; the API only queues', async () => {
  const [story, post] = [await template('story'), await template('post')];
  const id = await draft([
    { type: 'heading', text: 'جشنواره پاییزی لاوین ۱۴۰۵' },
    { type: 'paragraph', text: 'با Lavin CRM نسخه 2.5 فروش خود را ۳۰٪ افزایش دهید.' },
    { type: 'cta', text: 'همین حالا ثبت‌نام کنید' },
  ]);
  for (const templateId of [story, post]) {
    const started = performance.now();
    const queued = await call(people.writer, 'POST', `/drafts/${id}/renders`, {
      template_id: templateId,
    });
    expect(performance.now() - started).toBeLessThan(200);
    expect(queued.status).toBe(202);
    expect(queued.body).toMatchObject({ status: 'queued', files: [] });
    expect(queued.body.id).toEqual(expect.any(String));
  }
  await runJobs();
  const listed = await call<{ items: RenderItem[] }>(people.writer, 'GET', `/drafts/${id}/renders`);
  const byKind = Object.fromEntries(listed.body.items.map((item) => [item.kind, item]));
  expect(byKind.story).toMatchObject({ status: 'done', error: null });
  expect(byKind.story?.files).toEqual([expect.objectContaining({ width: 1080, height: 1920 })]);
  expect(byKind.post?.files).toEqual([expect.objectContaining({ width: 1080, height: 1080 })]);
  const { rows } = await pool.query<{ kind: string; files: { object_key: string }[] }>(
    'SELECT kind, files FROM cntn.render WHERE draft_id = $1',
    [id],
  );
  const sizes = Object.fromEntries(
    await Promise.all(
      rows.map(async (row) => [
        row.kind,
        pngSize(await store.get(String(row.files[0]?.object_key))),
      ]),
    ),
  );
  expect(sizes).toEqual({
    story: { width: 1080, height: 1920 },
    post: { width: 1080, height: 1080 },
  });
  const link = await call(people.writer, 'GET', `/renders/${byKind.story?.id}/files/1/url`);
  expect(link.status).toBe(200);
  const outside = await call(people.outsider, 'GET', `/renders/${byKind.story?.id}/files/1/url`);
  expect(outside.status).toBe(404);
}, 120000);

it('refuses text outside the safe area (worker) and over the channel limit (API)', async () => {
  const big = await template('story', 160);
  const id = await draft([
    { type: 'paragraph', text: 'متنی که در محدوده امن جا نمی‌شود '.repeat(8) },
  ]);
  const queued = await call(people.writer, 'POST', `/drafts/${id}/renders`, { template_id: big });
  expect(queued.status).toBe(202);
  await runJobs();
  const listed = await call<{ items: RenderItem[] }>(people.writer, 'GET', `/drafts/${id}/renders`);
  expect(listed.body.items[0]).toMatchObject({
    status: 'failed',
    error: 'TEXT_OUTSIDE_SAFE_AREA',
    files: [],
  });
  const long = await draft([{ type: 'paragraph', text: 'الف'.repeat(301) }]);
  const refused = await call(people.writer, 'POST', `/drafts/${long}/renders`, {
    template_id: big,
  });
  expect(refused).toMatchObject({ status: 422, body: { code: 'TEXT_TOO_LONG' } });
}, 120000);

it('lets only template managers change templates; a new layout is a new version', async () => {
  const id = await template('carousel');
  const create = { brand_id: brand, kind: 'post', name: 'نویسنده', layout: layout(40) };
  expect((await call(people.writer, 'POST', '/templates', create)).status).toBe(403);
  const change = { layout: layout(60) };
  expect((await call(people.writer, 'PATCH', `/templates/${id}`, change)).status).toBe(403);
  expect((await call(people.outsider, 'PATCH', `/templates/${id}`, change)).status).toBe(404);
  const changed = await call<{ layout: { font_size: number } }>(
    people.manager,
    'PATCH',
    `/templates/${id}`,
    change,
  );
  expect(changed).toMatchObject({ status: 200, body: { current_version: 2 } });
  expect(changed.body.layout.font_size).toBe(60);
  const listed = await call<{ items: Body[] }>(people.writer, 'GET', '/templates?kind=carousel');
  expect(listed.body.items.map((item) => item.id)).toEqual([id]);
});
