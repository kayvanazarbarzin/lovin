// @integration — T-313 briefs and the idea inbox on a migrated DB with the real permission matrix:
// a near-duplicate Persian idea (Arabic ی/ک, ZWNJ, digit and punctuation variants) is flagged with
// the original; other business units see neither (404 + audit) nor match; own-scope writers edit
// only their own ideas; "idea → task" opens a card on the content board that the tasks API shows.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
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
import { tasksRoutes } from './modules/tasks/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const ids = { unitA: '', unitB: '', brandA: '', brandB: '', board: '', team: '' };
const people: Record<'managerA' | 'creatorA' | 'managerB' | 'viewerA', TestPerson> = {} as never;
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let stop: () => Promise<void>;

async function seedOrg() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'id', 'ایده')", [tenant]);
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const brand =
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id';
  ids.brandA = await one(brand, [tenant, ids.unitA, 'برند الف']);
  ids.brandB = await one(brand, [tenant, ids.unitB, 'برند ب']);
  ids.team = await one(
    "INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'محتوا') RETURNING id",
    [tenant, ids.unitA],
  );
  ids.board = await one(
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'content', 'محتوا') RETURNING id",
    [tenant],
  );
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'ideas', 'ایده‌ها', 0)",
    [ids.board],
  );
}

async function seedPeople(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const person = (role: string, unitId: string, teams: string[] = []) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
      teams,
    });
  people.managerA = await person('marketing_manager', ids.unitA);
  people.creatorA = await person('content_creator', ids.unitA, [ids.team]);
  people.managerB = await person('marketing_manager', ids.unitB);
  people.viewerA = await person('viewer', ids.unitA);
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedOrg();
  await seedPeople(issuer);
  const audit = createAuditStore(pool);
  const engine = { complete: () => Promise.reject(new Error('standalone cards only')) };
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [contentRoutes({ pool, audit }), tasksRoutes({ pool, audit, engine })],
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

const call = (
  who: TestPerson,
  request: { method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: object; ifMatch?: string },
) =>
  app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });
const newIdea = (who: TestPerson, brandId: string, body: string) =>
  call(who, {
    method: 'POST',
    url: '/ideas',
    payload: { brand_id: brandId, body, tags: ['ویدئو'] },
  });

const ORIGINAL = 'ویدیوی کوتاه: «۵ نکته» برای مشتری‌های جدید!';
const VARIANT = 'ويديوي كوتاه 5 نكته براي مشتري هاي جديد';

describe('T-313 briefs and ideas', () => {
  let original = '';
  let originalBody = '';
  let variant = '';

  it('creates a brief for the own brand and hides it from other units', async () => {
    const created = await call(people.creatorA, {
      method: 'POST',
      url: '/briefs',
      payload: {
        brand_id: ids.brandA,
        title: 'بریف نوروز',
        goal: 'جذب مشتری تازه',
        channel: 'بله',
        format: 'ویدئو',
        time_budget_hours: 16,
        sources: [{ title: 'گزارش فروش', url: 'https://example.com/report' }],
      },
    });
    expect(created.statusCode).toBe(201);
    const id = String(created.json()['id']);
    expect((await call(people.managerB, { method: 'GET', url: `/briefs/${id}` })).statusCode).toBe(
      404,
    );
    const wrongBrand = await call(people.creatorA, {
      method: 'POST',
      url: '/briefs',
      payload: { brand_id: ids.brandB, title: 'x' },
    });
    expect(wrongBrand.statusCode).toBe(404);
  });

  it('flags a near-duplicate Persian idea with the original', async () => {
    const first = await newIdea(people.creatorA, ids.brandA, ORIGINAL);
    expect(first.statusCode).toBe(201);
    original = String(first.json()['id']);
    // Digits are normalized at the boundary (۵ → 5); the stored body is what the UI shows.
    originalBody = String(first.json()['body']);
    expect(first.json()).toMatchObject({ duplicates: [], duplicate_of_id: null });
    const second = await newIdea(people.managerA, ids.brandA, VARIANT);
    expect(second.statusCode).toBe(201);
    variant = String(second.json()['id']);
    expect(second.json()).toMatchObject({
      duplicate_of_id: original,
      duplicate_score: 1,
      duplicates: [{ id: original, body: originalBody, score: 1 }],
    });
    const near = await newIdea(
      people.managerA,
      ids.brandA,
      'ویدیوی کوتاه: ۵ نکته برای مشتریان جدید',
    );
    expect(near.json()['duplicates'][0]).toMatchObject({ id: original });
    const unrelated = await newIdea(
      people.managerA,
      ids.brandA,
      'مسابقهٔ عکاسی پاییزی در اینستاگرام',
    );
    expect(unrelated.json()).toMatchObject({ duplicates: [], duplicate_of_id: null });
  });

  it('keeps other business units apart (no match, 404 + audit)', async () => {
    const other = await newIdea(people.managerB, ids.brandB, VARIANT);
    expect(other.statusCode).toBe(201);
    expect(other.json()).toMatchObject({ duplicates: [], duplicate_of_id: null });
    const hidden = await call(people.managerB, { method: 'GET', url: `/ideas/${original}` });
    expect(hidden.statusCode).toBe(404);
    const { rows } = await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = 'content.brand.view' AND outcome = 'denied'
          AND entity_id = $1 AND actor_id = $2`,
      [original, people.managerB.id],
    );
    expect(rows).toHaveLength(1);
    const list = await call(people.managerB, { method: 'GET', url: '/ideas' });
    expect(list.json()['items']).toHaveLength(1);
    expect((await newIdea(people.viewerA, ids.brandA, 'ایده')).statusCode).toBe(403);
  });

  it('lets an own-scope writer edit only their own ideas', async () => {
    const edit = (id: string, ifMatch: string) =>
      call(people.creatorA, {
        method: 'PATCH',
        url: `/ideas/${id}`,
        payload: { priority: 1 },
        ifMatch,
      });
    expect((await edit(variant, '"1"')).statusCode).toBe(404);
    const own = await edit(original, '"1"');
    expect(own.statusCode).toBe(200);
    expect(own.headers['etag']).toBe('"2"');
    expect((await edit(original, '"1"')).statusCode).toBe(412);
  });

  it('turns an idea into a card on the content board, visible through the task API', async () => {
    const converted = await call(people.creatorA, {
      method: 'POST',
      url: `/ideas/${original}/task`,
    });
    expect(converted.statusCode).toBe(201);
    expect(converted.json()).toMatchObject({ status: 'converted' });
    const taskId = String(converted.json()['task_id']);
    const card = await call(people.creatorA, { method: 'GET', url: `/tasks/${taskId}` });
    expect(card.statusCode).toBe(200);
    expect(card.json()).toMatchObject({ title: originalBody, assignee_id: people.creatorA.id });
    const board = await call(people.managerA, { method: 'GET', url: `/tasks/boards/${ids.board}` });
    const cards = board
      .json()
      ['columns'].flatMap((column: { tasks: { id: string }[] }) => column.tasks);
    expect(cards.map((item: { id: string }) => item.id)).toContain(taskId);
    const again = await call(people.creatorA, { method: 'POST', url: `/ideas/${original}/task` });
    expect(again.json()).toMatchObject({ code: 'IDEA_NOT_NEW' });
    const locked = await call(people.creatorA, {
      method: 'PATCH',
      url: `/ideas/${original}`,
      payload: { priority: 2 },
      ifMatch: '"3"',
    });
    expect(locked.json()).toMatchObject({ code: 'IDEA_CONVERTED' });
    const { rows } = await pool.query(
      `SELECT aggregate_version FROM evnt.outbox WHERE event_type = 'content.idea.changed.v1'
          AND aggregate_id = $1 ORDER BY aggregate_version`,
      [original],
    );
    expect(rows.map((row) => Number(row.aggregate_version))).toEqual([1, 2, 3]);
  });
});
