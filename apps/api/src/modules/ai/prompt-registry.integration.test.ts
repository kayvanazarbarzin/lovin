// @integration — the prompt registry API on migrated PostgreSQL (T-303).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { createAuditStore } from '../audit/index.ts';
import { aiRoutes } from './index.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const otherTenant = randomUUID();
const path = '/api/v1/ai/prompts';
const PASSED = { passed: true as const, runId: randomUUID() };
let db: Awaited<ReturnType<typeof startLavinDatabase>>;
let pool: pg.Pool;
let app: FastifyInstance;
let author: TestPerson;
let publisher: TestPerson;
let viewer: TestPerson;
let foreign: TestPerson;

beforeAll(async () => {
  db = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(db.app);
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'ai-test', 'AI'), ($2, 'ai-other', 'Other')",
    [tenant, otherTenant],
  );
  author = await createPerson(pool, issuer, { tenantId: tenant, role: 'ai_admin' });
  publisher = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  viewer = await createPerson(pool, issuer, { tenantId: tenant, role: 'brand_approver' });
  foreign = await createPerson(pool, issuer, { tenantId: otherTenant, role: 'ai_admin' });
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
    // the lifecycle only; the EVAL gate itself is covered by eval-gate.integration.test.ts
    modules: [
      aiRoutes({
        pool,
        audit,
        activationGate: async () => PASSED,
        startEvalRun: async () => ({ status: 404, code: 'NOT_FOUND' }),
      }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.container.stop();
}, 120_000);

function call(
  who: TestPerson,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  suffix = '',
  payload?: object,
) {
  return app.inject({
    method,
    url: path + suffix,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });
}

async function candidate(body: string) {
  const draft = await call(author, 'POST', '', { key: 'rag.answer', body, model_ref: 'chat' });
  expect(draft.statusCode).toBe(201);
  const id = draft.json<{ id: string }>().id;
  expect((await call(author, 'POST', `/${id}/submit`)).json()).toMatchObject({
    status: 'candidate',
  });
  return id;
}

async function statuses() {
  const list = await call(publisher, 'GET', '?key=rag.answer');
  return Object.fromEntries(
    list.json<{ version: number; status: string }[]>().map((row) => [row.version, row.status]),
  );
}

it('activates a candidate only by a second user and rolls back to the previous version', async () => {
  const first = await candidate('پاسخ را فقط از منابع بده. v1');
  const same = await call(author, 'POST', `/${first}/activate`);
  expect(same.statusCode).toBe(409);
  expect(same.json()).toMatchObject({ code: 'SECOND_APPROVER_REQUIRED' });
  const active = await call(publisher, 'POST', `/${first}/activate`);
  expect(active.json()).toMatchObject({
    status: 'active',
    version: 1,
    approved_by: publisher.id,
    eval_run_id: PASSED.runId,
  });

  const second = await candidate('پاسخ را فقط از منابع بده. v2');
  expect((await call(publisher, 'POST', `/${second}/activate`)).statusCode).toBe(200);
  expect(await statuses()).toEqual({ 1: 'retired', 2: 'active' });

  const back = await call(publisher, 'POST', `/${first}/rollback`);
  expect(back.json()).toMatchObject({ status: 'active', version: 1 });
  expect(await statuses()).toEqual({ 1: 'active', 2: 'rolled_back' });

  const events = await pool.query(
    `SELECT payload FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'ai.prompt.changed.v1'
      ORDER BY occurred_at`,
    [tenant],
  );
  expect(events.rows.map((row) => row.payload.version)).toEqual([1, 2, 1]);
  const audit = await pool.query(
    `SELECT action FROM logs.audit_event WHERE tenant_id = $1 AND entity_type = 'prompt_version'`,
    [tenant],
  );
  expect(audit.rows.map((row) => row.action)).toEqual(
    expect.arrayContaining([
      'ai.prompt.draft',
      'ai.prompt.submit',
      'ai.prompt.activate',
      'ai.prompt.rollback',
    ]),
  );
});

it('edits and deletes drafts only, and the editor becomes the author', async () => {
  const draft = await call(author, 'POST', '', {
    key: 'summary.call',
    body: 'خلاصه کن',
    model_ref: 'fast',
  });
  const id = draft.json<{ id: string }>().id;
  const edited = await call(publisher, 'PATCH', `/${id}`, { params: { temperature: 0.2 } });
  expect(edited.json()).toMatchObject({ created_by: publisher.id, params: { temperature: 0.2 } });
  await call(publisher, 'POST', `/${id}/submit`);
  expect((await call(publisher, 'POST', `/${id}/activate`)).statusCode).toBe(409);
  expect((await call(author, 'PATCH', `/${id}`, { body: 'x' })).statusCode).toBe(409);
  expect((await call(author, 'DELETE', `/${id}`)).statusCode).toBe(409);
  const spare = await call(author, 'POST', '', {
    key: 'summary.call',
    body: 'y',
    model_ref: 'fast',
  });
  expect((await call(author, 'DELETE', `/${spare.json<{ id: string }>().id}`)).statusCode).toBe(
    204,
  );
});

it('refuses a viewer without edit and hides other tenants with an audit row', async () => {
  const create = await call(viewer, 'POST', '', {
    key: 'rag.answer',
    body: 'x',
    model_ref: 'chat',
  });
  expect(create.statusCode).toBe(403);
  const [prompt] = (await call(publisher, 'GET', '?key=rag.answer')).json<{ id: string }[]>();
  for (const suffix of ['', '/activate', '/rollback']) {
    const method = suffix ? 'POST' : 'GET';
    const response = await call(foreign, method, `/${prompt?.id}${suffix}`);
    expect(response.statusCode).toBe(404);
  }
  const denied = await pool.query(
    `SELECT count(*)::int AS n FROM logs.audit_event WHERE tenant_id = $1 AND actor_id = $2
        AND outcome = 'denied'`,
    [otherTenant, foreign.id],
  );
  expect(denied.rows[0].n).toBeGreaterThanOrEqual(3);
});
