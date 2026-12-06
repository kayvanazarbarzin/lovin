// @integration — T-312 Brand Core versions on a migrated DB with the real permission matrix: two
// saves give versions 1 and 2; v1 is approved by a second manager (its author cannot), then v2
// retires it, and a rollback to v1 restores its sections as v3 — each current change with audit
// and `content.brand.changed.v1`. A unit-B brand manager cannot edit unit A's core (404 + audit),
// and a content creator (view only) can read but not save.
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
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
let brand = '';
type Who = 'author' | 'approver' | 'managerB' | 'creator';
const people: Record<Who, TestPerson> = {} as never;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bc', 'برند')", [tenant]);
  const unit = async (name: string) => {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenant, name],
    );
    return String(rows[0]?.id);
  };
  const [a, b] = [await unit('واحد الف'), await unit('واحد ب')];
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.author = await person('marketing_manager', a);
  people.approver = await person('marketing_manager', a);
  people.managerB = await person('marketing_manager', b);
  people.creator = await person('content_creator', a);
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند الف') RETURNING id",
    [tenant, a],
  );
  brand = String(rows[0]?.id);
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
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

const sections = (tone: string) => ({
  audience: 'مدیران فروش شرکت‌های کوچک',
  value_proposition: 'فروش بیشتر با پیگیری منظم',
  personality: 'دقیق و صمیمی',
  tone,
  key_messages: ['هر سرنخ پیگیری می‌شود'],
  pillars: ['آموزش', 'نتیجه'],
  colours: [{ hex: '#1A73E8', name: 'آبی اصلی' }],
  logo_asset_id: null,
  words: { allowed: ['همراه'], forbidden: ['ارزان‌ترین'] },
  ctas: ['درخواست دمو'],
  legal_requirements: ['ذکر شرایط تخفیف'],
  red_lines: ['مقایسه با رقیب به نام'],
  sources: ['گزارش فروش ۱۴۰۴'],
});

const call = (who: TestPerson, method: 'GET' | 'POST', path = '', payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/brands/${brand}/core/versions${path}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

async function statuses() {
  const list = await call(people.creator, 'GET');
  expect(list.statusCode).toBe(200);
  const items = list.json<{ items: { number: number; status: string }[] }>().items;
  return Object.fromEntries(items.map((row) => [row.number, row.status]));
}

async function brandEvents() {
  const { rows } = await pool.query<{ aggregate_version: string }>(
    `SELECT aggregate_version FROM evnt.outbox
      WHERE event_type = 'content.brand.changed.v1' AND aggregate_id = $1 ORDER BY aggregate_version`,
    [brand],
  );
  return rows.map((row) => Number(row.aggregate_version));
}

async function auditActions() {
  const { rows } = await pool.query<{ action: string }>(
    `SELECT action FROM logs.audit_event
      WHERE tenant_id = $1 AND entity_type = 'content.brand_core_version' ORDER BY occurred_at`,
    [tenant],
  );
  return rows.map((row) => row.action);
}

describe('brand core versions', () => {
  const ids: string[] = [];

  it('saves two versions, approves v2 by a second manager and rolls back to v1', async () => {
    for (const tone of ['رسمی', 'گرم و کوتاه']) {
      const saved = await call(people.author, 'POST', '', sections(tone));
      expect(saved.statusCode).toBe(201);
      expect(saved.json()).toMatchObject({ status: 'draft', created_by: people.author.id });
      ids.push(String(saved.json()['id']));
    }
    const [v1, v2] = ids;
    expect(await statuses()).toEqual({ 1: 'draft', 2: 'draft' });
    const own = await call(people.author, 'POST', `/${v2}/approve`);
    expect(own.statusCode).toBe(409);
    expect(own.json()['code']).toBe('SECOND_APPROVER_REQUIRED');
    expect((await call(people.approver, 'POST', `/${v1}/approve`)).statusCode).toBe(200);
    const approved = await call(people.approver, 'POST', `/${v2}/approve`);
    expect(approved.json()).toMatchObject({ status: 'approved', approved_by: people.approver.id });
    expect(await statuses()).toEqual({ 1: 'retired', 2: 'approved' });

    const back = await call(people.author, 'POST', `/${v1}/rollback`);
    expect(back.statusCode).toBe(200);
    expect(back.json()).toMatchObject({ number: 3, status: 'approved', restored_from: v1 });
    expect(back.json()['sections']['tone']).toBe('رسمی');
    expect(await statuses()).toEqual({ 1: 'retired', 2: 'retired', 3: 'approved' });
    expect(await brandEvents()).toEqual([2, 3, 4]);
    expect(await auditActions()).toEqual([
      'content.brand.core.save',
      'content.brand.core.save',
      'content.brand.core.approve',
      'content.brand.core.approve',
      'content.brand.core.rollback',
    ]);
  });

  it('refuses steps the version state does not allow', async () => {
    const [v1, v2] = ids;
    const again = await call(people.approver, 'POST', `/${v2}/approve`);
    expect(again.statusCode).toBe(409);
    expect(again.json()['code']).toBe('CORE_VERSION_STATE');
    const draft = await call(people.author, 'POST', '', sections('تازه'));
    const rollbackDraft = await call(people.author, 'POST', `/${draft.json()['id']}/rollback`);
    expect(rollbackDraft.json()['code']).toBe('CORE_VERSION_STATE');
    expect((await call(people.author, 'POST', `/${v1}/rollback`)).statusCode).toBe(200);
  });

  it('keeps a unit-B brand manager out of unit A (404 + audit)', async () => {
    const save = await call(people.managerB, 'POST', '', sections('بیگانه'));
    expect(save.statusCode).toBe(404);
    expect((await call(people.managerB, 'POST', `/${ids[1]}/rollback`)).statusCode).toBe(404);
    expect((await call(people.managerB, 'GET')).statusCode).toBe(404);
    const { rows } = await pool.query(
      `SELECT action FROM logs.audit_event WHERE outcome = 'denied' AND actor_id = $1`,
      [people.managerB.id],
    );
    expect(rows.map((row) => row['action'])).toEqual(
      expect.arrayContaining(['content.brand.manage', 'content.brand.view']),
    );
  });

  it('lets a content creator read but not save, and validates the sections', async () => {
    expect((await call(people.creator, 'GET')).statusCode).toBe(200);
    expect((await call(people.creator, 'POST', '', sections('x'))).statusCode).toBe(403);
    const bad = { ...sections('x'), colours: [{ hex: 'blue', name: 'آبی' }] };
    expect((await call(people.author, 'POST', '', bad)).statusCode).toBe(400);
    const extra = { ...sections('x'), unknown: 'y' };
    expect((await call(people.author, 'POST', '', extra)).statusCode).toBe(400);
  });
});
