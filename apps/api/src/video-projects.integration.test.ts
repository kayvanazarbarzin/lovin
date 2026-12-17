// @integration — T-555 video projects on a migrated DB with the real permission matrix and
// `feature.content.video_edit` on: a unit-A content creator saves a 3-track timeline (ETag, If-Match,
// 412 when stale) using only unit A's assets (a unit-B asset or an image used as a clip → 422); a
// unit-B creator gets 404 on read, save and render and an empty list; a sales agent may read and
// list (without timelines, T-556) but not save (403). Renders
// are refused before any job — without render minutes (409), over the tenant's length or track
// limits (413), on an empty timeline (422) — and a queued compose carries the plan at the limit's
// resolution. A tenant's second heavy job waits while the first runs; an asset job does not wait.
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
import { claimMediaJob } from './modules/content/media-jobs.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const ids = { a: '', b: '', clipA: '', clipB: '', music: '', image: '', foreign: '' };
const people: Record<'creatorA' | 'creatorB' | 'viewer', TestPerson> = {} as never;
let limitsVersion = 0;
type Json = Record<string, unknown>;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function asset(kind: string, unit: string) {
  const id = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, $3, 'منبع', $4) RETURNING id`,
    [tenant, unit, kind, people.creatorA.id],
  );
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'f', 'webm', 'video/webm', 10, 'clean', $4)`,
    [tenant, id, `${tenant}/assets/${randomUUID()}`, people.creatorA.id],
  );
  return id;
}

/** Activates the tenant's video limits (a new version each time). */
async function limits(value: Json) {
  limitsVersion += 1;
  await pool.query(
    `UPDATE conf.value SET status = 'superseded' WHERE key = 'content.video_limits'
        AND tenant_id = $1 AND status = 'active'`,
    [tenant],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('content.video_limits', $1, 'prod', $2, $3, 'active', $4)`,
    [tenant, JSON.stringify(value), limitsVersion, people.creatorA.id],
  );
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'vp', 'ویدئو')", [tenant]);
  const unit = (name: string) =>
    one('INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id', [
      tenant,
      name,
    ]);
  [ids.a, ids.b] = [await unit('واحد الف'), await unit('واحد ب')];
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.creatorA = await person('content_creator', ids.a);
  people.creatorB = await person('content_creator', ids.b);
  people.viewer = await person('sales_agent', ids.a);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.video_edit', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, people.creatorA.id],
  );
  ids.clipA = await asset('video', ids.a);
  ids.clipB = await asset('video', ids.a);
  ids.music = await asset('audio', ids.a);
  ids.image = await asset('image', ids.a);
  ids.foreign = await asset('video', ids.b);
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

const clip = (id: string, start: number, range: [number, number], crossfade = 0) => ({
  type: 'clip',
  asset_id: id,
  version: 1,
  start,
  in: range[0],
  out: range[1],
  crossfade,
});
/** 11 s: two clips with a 1 s crossfade, a text card, music at −12 dB. */
const timeline = (first = ids.clipA) => ({
  tracks: [
    { kind: 'visual', items: [clip(first, 0, [0, 6]), clip(ids.clipB, 5, [10, 16], 1)] },
    { kind: 'visual', items: [{ type: 'text', text: 'تخفیف پاییزه', start: 1, duration: 3 }] },
    {
      kind: 'audio',
      items: [
        { type: 'audio', asset_id: ids.music, version: 1, start: 0, in: 0, out: 11, gain_db: -12 },
      ],
    },
  ],
});

async function call(who: TestPerson, method: 'GET' | 'POST' | 'PUT', url: string, extra = {}) {
  const reply = await app.inject({ method, url: `/api/v1${url}`, headers: who.headers, ...extra });
  return { status: reply.statusCode, body: reply.json() as Json, etag: reply.headers['etag'] };
}
const create = (who: TestPerson, payload: Json) =>
  call(who, 'POST', '/video-projects', { payload });
const render = (who: TestPerson, id: string, kind = 'compose') =>
  call(who, 'POST', `/video-projects/${id}/render-jobs`, { payload: { kind } });
const jobCount = async () =>
  Number(
    (
      await pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM cntn.media_job WHERE tenant_id = $1',
        [tenant],
      )
    ).rows[0]?.n,
  );

describe('T-555 video projects', () => {
  let project = '';

  it('saves a timeline in the unit with If-Match; other units and viewers cannot change it', async () => {
    const body = { business_unit_id: ids.a, title: 'ویدئوی پاییز', preset: '9:16' };
    const made = await create(people.creatorA, { ...body, timeline: timeline() });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.etag).toBe('"1"');
    project = String(made.body['id']);
    expect((await call(people.viewer, 'GET', `/video-projects/${project}`)).status).toBe(200);
    expect((await call(people.creatorB, 'GET', `/video-projects/${project}`)).status).toBe(404);
    const listed = async (who: TestPerson) =>
      ((await call(who, 'GET', '/video-projects')).body['items'] as Json[]).map((item) => [
        item['id'],
        item['title'],
        'timeline' in item,
      ]);
    expect(await listed(people.viewer)).toEqual([[project, 'ویدئوی پاییز', false]]);
    expect(await listed(people.creatorB)).toEqual([]);
    const save = (who: TestPerson, version: string, payload: Json) =>
      call(who, 'PUT', `/video-projects/${project}`, {
        payload,
        headers: { ...who.headers, 'if-match': version },
      });
    const edit = { title: 'ویدئوی پاییز ۲', preset: '9:16', timeline: timeline() };
    expect((await save(people.creatorA, '"1"', edit)).etag).toBe('"2"');
    expect((await save(people.creatorA, '"1"', edit)).status).toBe(412);
    expect((await save(people.creatorB, '"2"', edit)).status).toBe(404);
    expect((await save(people.viewer, '"2"', edit)).status).toBe(403);
    const foreign = await save(people.creatorA, '"2"', {
      ...edit,
      timeline: timeline(ids.foreign),
    });
    expect(foreign.body['code']).toBe('VIDEO_SOURCE_INVALID');
    const imageAsClip = await create(people.creatorA, { ...body, timeline: timeline(ids.image) });
    expect([imageAsClip.status, imageAsClip.body['code']]).toEqual([422, 'VIDEO_SOURCE_INVALID']);
    expect((await create(people.creatorB, { ...body, timeline: { tracks: [] } })).status).toBe(403);
  });

  it('refuses renders without minutes, over the limits or of an empty timeline, queueing nothing', async () => {
    expect((await render(people.creatorA, project)).body['code']).toBe('VIDEO_MINUTES_EXHAUSTED');
    const base = {
      max_seconds: 600,
      max_tracks: 8,
      max_resolution: 720,
      monthly_render_minutes: 10,
    };
    await limits({ ...base, max_seconds: 10 });
    expect(await render(people.creatorA, project)).toMatchObject({
      status: 413,
      body: { code: 'VIDEO_TOO_LONG' },
    });
    await limits({ ...base, max_tracks: 2 });
    expect((await render(people.creatorA, project)).body['code']).toBe('VIDEO_TOO_MANY_TRACKS');
    const empty = await create(people.creatorA, {
      business_unit_id: ids.a,
      title: 'خالی',
      preset: '1:1',
    });
    await limits(base);
    expect((await render(people.creatorA, String(empty.body['id']))).status).toBe(422);
    expect((await render(people.creatorB, project)).status).toBe(404);
    expect((await render(people.viewer, project)).status).toBe(403);
    expect(
      (await call(people.creatorB, 'GET', `/video-projects/${project}/render-jobs`)).status,
    ).toBe(404);
    expect(await jobCount()).toBe(0);
  });

  it('queues the plan at the limit; a second heavy job waits while the first runs', async () => {
    const first = await render(people.creatorA, project);
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const preview = await render(people.creatorA, project, 'preview');
    const plans = await pool.query<{ kind: string; plan: Json }>(
      `SELECT kind, params -> 'plan' AS plan FROM cntn.media_job WHERE video_project_id = $1
        ORDER BY created_at`,
      [project],
    );
    expect(
      plans.rows.map((row) => [
        row.kind,
        row.plan['width'],
        row.plan['height'],
        row.plan['duration'],
      ]),
    ).toEqual([
      ['compose', 720, 1280, 11],
      ['preview', 360, 640, 11],
    ]);
    expect((plans.rows[0]?.plan['sources'] as unknown[]).length).toBe(3);
    const assetJob = await one(
      `INSERT INTO cntn.media_job (tenant_id, business_unit_id, asset_id, asset_version, kind, created_by)
       VALUES ($1, $2, $3, 1, 'probe', $4) RETURNING id`,
      [tenant, ids.a, ids.clipA, people.creatorA.id],
    );
    expect((await claimMediaJob(pool, 60_000))?.id).toBe(first.body['id']);
    expect((await claimMediaJob(pool, 60_000))?.id).toBe(assetJob);
    expect(await claimMediaJob(pool, 60_000)).toBeUndefined();
    await pool.query("UPDATE cntn.media_job SET status = 'done' WHERE id = $1", [first.body['id']]);
    expect((await claimMediaJob(pool, 60_000))?.id).toBe(preview.body['id']);
    const listed = await call(people.viewer, 'GET', `/video-projects/${project}/render-jobs`);
    expect((listed.body['items'] as Json[]).map((item) => item['status'])).toEqual([
      'running',
      'done',
    ]);
  });

  it('counts this month’s render minutes across racing projects, failed jobs given back', async () => {
    // 10 minutes = 600 s; 22 s are used above, so 52 renders of 11 s fit, whichever project asks.
    const payload = { business_unit_id: ids.a, title: 'دوم', preset: '1:1', timeline: timeline() };
    const targets = [project, String((await create(people.creatorA, payload)).body['id'])];
    const asks = Array.from({ length: 60 }, (_, index) => targets[index % 2] as string);
    const replies = await Promise.all(asks.map((id) => render(people.creatorA, id, 'preview')));
    const statuses = replies.map((reply) => reply.status);
    expect([202, 409].map((code) => statuses.filter((s) => s === code).length)).toEqual([52, 8]);
    await pool.query(
      `UPDATE cntn.media_job SET status = 'failed', error = 'MEDIA_FAILED'
        WHERE tenant_id = $1 AND status = 'queued'`,
      [tenant],
    );
    expect((await render(people.creatorA, project)).status).toBe(202);
  });

  it('lets only one of two racing workers run a tenant’s heavy job', async () => {
    await pool.query("UPDATE cntn.media_job SET status = 'done' WHERE status = 'running'");
    expect((await render(people.creatorA, project, 'preview')).status).toBe(202);
    const client = await pool.connect();
    await client.query('BEGIN');
    const first = await claimMediaJob(client, 60_000);
    // The second claim takes the other job and then waits on the unique index for the first.
    const second = claimMediaJob(pool, 60_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await client.query('COMMIT');
    client.release();
    expect([first?.kind, await second]).toEqual(['compose', undefined]);
    const running = await pool.query(
      `SELECT count(*)::int AS n FROM cntn.media_job WHERE tenant_id = $1 AND status = 'running'`,
      [tenant],
    );
    expect(running.rows[0]?.n).toBe(1);
  });
});
