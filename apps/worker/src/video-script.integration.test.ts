// @integration — T-557 template video from a script, rendered by the real sandboxed runner image
// (services/media-worker, run with no network) with a migrated DB and S3. A reviewed 3-paragraph
// `video_script` draft becomes a 3-scene project — the brand's logo image under the whole video, a
// card and the paragraph's subtitle cues per scene — whose scene lengths follow the text and whose
// compose is a WebM of the timeline's length; a picked image of the unit replaces the logo, one of
// another unit is refused (422). An AI version not yet accepted is refused (409), as are another
// format (422), a person without upload (403), a draft viewer who may upload only in another unit
// (403) and another unit's writer (404); nothing is made.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildApp,
  contentRoutes,
  createAuditStore,
  createTokenVerifier,
  runMediaJob,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { CATALOG, isFeatureEnabled, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import pg from 'pg';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCoverOverlay } from './content-cover.ts';
import { migratedDatabase } from './test-support/bpm.ts';
import { seedAsset } from './test-support/media.ts';

disableRyukOnWindows();
const IMAGE = 'lavin-media-worker:test';
let db: Awaited<ReturnType<typeof migratedDatabase>>;
let seaweed: StartedSeaweed;
let runner: StartedTestContainer;
let pool: pg.Pool;
let store: ObjectStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let jobsDir: string;
const people: Record<'writer' | 'agent' | 'stranger' | 'mixed', TestPerson> = {} as never;
const tenant = randomUUID();
const ids = { unit: '', other: '', brand: '', logo: '', photo: '', foreign: '' };
type Json = Record<string, unknown>;
type Item = { type: string; role?: string; text?: string; start: number; duration: number };

const PARAGRAPHS = [
  'پاییز امسال با ۳ پیشنهاد تازه آمده‌ایم.',
  'هر مشتری که تا پایان آبان خرید کند، ارسال رایگان و هدیهٔ ویژه می‌گیرد و می‌تواند تا دو هفته کالا را بدون پرسش پس بدهد؛ پشتیبانی ما هم هر روز هفته پاسخ‌گوست.',
  'همین امروز به فروشگاه سر بزنید.',
];
const SCRIPT = [
  { type: 'heading', text: 'پیشنهاد پاییز' },
  ...PARAGRAPHS.map((text) => ({ type: 'paragraph', text })),
].map((item) => ({ ...item, dir: 'auto', asset_id: null }));

const query = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
const setting = (key: string, value: unknown) =>
  pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, JSON.stringify(value), people.writer.id],
  );

/** A draft of the writer in unit A whose version 1 is the script (`ai` = an AI version). */
const seedDraft = async (format: string, ai: Json | null = null) => {
  const draft = await query(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, $4, 'ویدئوی پاییز', $5) RETURNING id`,
    [tenant, ids.unit, ids.brand, format, people.writer.id],
  );
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by, ai)
     VALUES ($1, 1, $2, $3, $4, $5)`,
    [draft, tenant, { blocks: SCRIPT }, people.writer.id, ai],
  );
  return draft;
};

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'vs', 'اسکریپت')", [
    tenant,
  ]);
  const unit = (name: string) =>
    query('INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id', [
      tenant,
      name,
    ]);
  [ids.unit, ids.other] = [await unit('الف'), await unit('ب')];
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.writer = await person('content_creator', ids.unit);
  people.agent = await person('sales_agent', ids.unit);
  people.stranger = await person('content_creator', ids.other);
  // Views unit A's drafts, uploads only in unit B.
  people.mixed = await person('viewer', ids.unit);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'content_creator'`,
    [tenant, people.mixed.id, ids.other],
  );
  await setting('feature.content.video_edit', true);
  const limits = {
    max_seconds: 600,
    max_tracks: 8,
    max_resolution: 480,
    monthly_render_minutes: 5,
  };
  await setting('content.video_limits', limits);
  const logo = await made('logo.jpeg', ['-f', 'lavfi', '-i', 'testsrc2=size=640x360']);
  const owner = { tenant, unit: ids.unit, owner: people.writer.id, title: 'لوگو' };
  const file = { body: logo, fileType: 'jpeg', media: 'image/jpeg', kind: 'image' as const };
  ids.logo = await seedAsset({ pool, store }, owner, file);
  ids.photo = await seedAsset({ pool, store }, { ...owner, title: 'عکس' }, file);
  const foreign = { ...owner, unit: ids.other, owner: people.stranger.id, title: 'عکس ب' };
  ids.foreign = await seedAsset({ pool, store }, foreign, file);
  ids.brand = await query(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unit, 'برند'],
  );
  await pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [
      tenant,
      ids.unit,
      ids.brand,
      { colours: [], logo_asset_id: ids.logo },
      people.writer.id,
      people.agent.id,
    ],
  );
}

/** One frame made by the runner image's FFmpeg. */
async function made(name: string, input: string[]) {
  const args = ['ffmpeg', '-loglevel', 'error', ...input, '-frames:v', '1', '-y', `/jobs/${name}`];
  const run = await runner.exec(args);
  if (run.exitCode !== 0) throw new Error(`${name}: ${run.output}`);
  return readFileSync(join(jobsDir, name));
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-script-'));
  await GenericContainer.fromDockerfile(
    join(import.meta.dirname, '../../../services/media-worker'),
  ).build(IMAGE, { deleteOnExit: false });
  [db, seaweed, runner] = await Promise.all([
    migratedDatabase(),
    startSeaweed(),
    new GenericContainer(IMAGE)
      .withNetworkMode('none')
      .withUser('root')
      .withEnvironment({ MEDIA_WALL_SECONDS: '300' })
      .withBindMounts([{ source: jobsDir, target: '/jobs' }])
      .start(),
  ]);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-script' });
  await store.ensureBucket();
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
    modules: [contentRoutes({ pool, audit, files: { store, clamd: null } })],
  });
}, 1_800_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  // The runner writes as root into the bind mount; on Linux only it can delete those files.
  await runner?.exec(['find', '/jobs', '-mindepth', '1', '-delete']);
  await Promise.all([db?.container.stop(), seaweed?.stop(), runner?.stop()]);
  rmSync(jobsDir, { recursive: true, force: true });
});

async function call(person: TestPerson, url: string, payload: Json) {
  const reply = await app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: person.headers,
    payload,
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}
const fromScript = (person: TestPerson, draftId: string) =>
  call(person, '/video-projects/from-script', { draft_id: draftId, preset: '9:16' });
const end = (item: Item) => item.start + item.duration;
const projects = async () =>
  Number((await pool.query('SELECT count(*) FROM cntn.video_project')).rows[0]?.count);

describe('T-557 template video from a script', () => {
  let timeline: { tracks: { items: Item[] }[] } = { tracks: [] };
  let project = '';

  it('turns a reviewed 3-paragraph script into a 3-scene timeline whose lengths follow the text', async () => {
    const created = await fromScript(people.writer, await seedDraft('video_script'));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    project = String(created.body['id']);
    timeline = created.body['timeline'] as typeof timeline;
    const [images, cards, subtitles] = timeline.tracks.map((track) => track.items);
    expect(cards?.map((card) => [card.role, card.text])).toEqual(
      PARAGRAPHS.map(() => ['card', 'پیشنهاد پاییز']),
    );
    const length = end(cards?.at(-1) as Item);
    expect(images?.map((image) => [image.type, image.start, end(image)])).toEqual([
      ['image', 0, length],
    ]);
    expect(images?.[0]).toMatchObject({ asset_id: ids.logo, version: 1 });
    const lengths = (cards ?? []).map((card) => card.duration);
    expect(lengths[1]).toBeGreaterThan(lengths[0] as number);
    expect(lengths[1]).toBeGreaterThan(lengths[2] as number);
    cards?.forEach((card, index) => {
      const cues = (subtitles ?? []).filter(
        (cue) => cue.start >= card.start && end(cue) <= end(card) + 1e-6,
      );
      expect(cues.every((cue) => cue.role === 'subtitle')).toBe(true);
      expect(cues[0]?.start).toBe(card.start);
      expect(end(cues.at(-1) as Item)).toBeCloseTo(end(card), 6);
      expect(cues.map((cue) => cue.text).join(' ')).toBe(PARAGRAPHS[index]);
    });
  });

  it('composes the generated timeline to WebM of its length, with the logo as a source', async () => {
    const queued = await call(people.writer, `/video-projects/${project}/render-jobs`, {
      kind: 'compose',
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);
    const deps = { pool, store, jobsDir, resultTimeoutMs: 300_000, pollMs: 200 };
    expect(await runMediaJob({ ...deps, coverOverlay: renderCoverOverlay })).toBe(true);
    const { rows } = await pool.query<{ status: string; error: string | null; result: Json }>(
      'SELECT status, error, result FROM cntn.media_job WHERE id = $1',
      [queued.body['id']],
    );
    expect(rows[0]?.error ?? null).toBeNull();
    expect(rows[0]?.status).toBe('done');
    const output = (rows[0]?.result['outputs'] as Json[])[0] as Json;
    const length = Math.max(...timeline.tracks.flatMap((track) => track.items.map(end)));
    expect(Math.abs(Number(output['duration']) - length)).toBeLessThanOrEqual(0.1);
    expect([output['width'], output['height']]).toEqual([480, 854]);
    expect(rows[0]?.result['sources']).toEqual([{ asset_id: ids.logo, version: 1 }]);
  }, 600_000);

  it('refuses an AI version not yet accepted and a draft that is not a video script', async () => {
    const before = await projects();
    const ai = { prompt_key: 'content.copy', model_version: 'test' };
    const unreviewed = await fromScript(people.writer, await seedDraft('video_script', ai));
    expect([unreviewed.status, unreviewed.body['code']]).toEqual([409, 'AI_VERSION_NOT_ACCEPTED']);
    const article = await fromScript(people.writer, await seedDraft('article'));
    expect([article.status, article.body['code']]).toEqual([422, 'DRAFT_NOT_SCRIPT']);
    expect(await projects()).toBe(before);
  });

  it('refuses a viewer without upload (403) and another unit’s writer (404)', async () => {
    const draft = await seedDraft('video_script');
    const before = await projects();
    expect((await fromScript(people.agent, draft)).status).toBe(403);
    expect((await fromScript(people.stranger, draft)).status).toBe(404);
    expect(await projects()).toBe(before);
  });

  it('refuses a draft viewer who may upload only in another unit (403)', async () => {
    const draft = await seedDraft('video_script');
    const before = await projects();
    expect((await fromScript(people.mixed, draft)).status).toBe(403);
    expect(await projects()).toBe(before);
  });

  it('puts a picked image of the unit under the scenes and refuses one of another unit', async () => {
    const draft = await seedDraft('video_script');
    const pick = (assetId: string) =>
      call(people.writer, '/video-projects/from-script', {
        ...{ draft_id: draft, preset: '1:1' },
        image: { asset_id: assetId, version: 1 },
      });
    const picked = await pick(ids.photo);
    expect(picked.status, JSON.stringify(picked.body)).toBe(201);
    const tracks = (picked.body['timeline'] as typeof timeline).tracks;
    expect(tracks[0]?.items).toMatchObject([{ type: 'image', asset_id: ids.photo, version: 1 }]);
    const before = await projects();
    const foreign = await pick(ids.foreign);
    expect([foreign.status, foreign.body['code']]).toEqual([422, 'VIDEO_SOURCE_INVALID']);
    expect(await projects()).toBe(before);
  });
});
