// @integration — the definition API on migrated PostgreSQL and Flowable 7.2.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { complaintReview, toBpmnXml } from '@lavin/bpmn';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startFlowable,
  startLavinDatabase,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { Network } from 'testcontainers';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { createAuditStore } from '../audit/index.ts';
import { approve, rollback } from './deployment.ts';
import { simulateDraft, validateDraft } from './lifecycle.ts';
import { workflowRoutes } from './index.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const otherTenant = randomUUID();
const key = 'BPM-DEFINITION-TEST';
const path = '/api/v1/workflows/definitions';
let network: Awaited<ReturnType<Network['start']>>;
let bpm: Awaited<ReturnType<typeof startFlowable>>;
let db: Awaited<ReturnType<typeof startLavinDatabase>>;
let pool: pg.Pool;
let app: FastifyInstance;
let author: TestPerson;
let reviewer: TestPerson;
let anotherTenant: TestPerson;
let outsider: TestPerson;
let engine: ReturnType<typeof flowableClient>;

async function prepareDatabase() {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(db.app);
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bpm-test', 'BPM'), ($2, 'bpm-other', 'Other')",
    [tenant, otherTenant],
  );
  author = await createPerson(pool, issuer, { tenantId: tenant, role: 'process_admin' });
  reviewer = await createPerson(pool, issuer, { tenantId: tenant, role: 'process_admin' });
  anotherTenant = await createPerson(pool, issuer, {
    tenantId: otherTenant,
    role: 'process_admin',
  });
  outsider = await createPerson(pool, issuer, { tenantId: tenant, role: 'sales_agent' });
}

beforeAll(async () => {
  network = await new Network().start();
  [db, bpm] = await Promise.all([startLavinDatabase(), startFlowable(network)]);
  await prepareDatabase();
  engine = flowableClient(bpm.rest);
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
    modules: [workflowRoutes({ pool, audit, engine })],
  });
});

afterAll(async () => {
  await app?.close();
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([db?.container.stop(), bpm?.stop()]);
  await network?.stop();
}, 120_000);

function post(
  who: TestPerson,
  suffix: string,
  payload?: Record<string, unknown>,
  requestKey?: string,
) {
  return app.inject({
    method: 'POST',
    url: path + suffix,
    headers: { ...who.headers, ...(requestKey ? { 'idempotency-key': requestKey } : {}) },
    ...(payload ? { payload } : {}),
  });
}

async function draft(name: string, who = author) {
  const xml = await toBpmnXml({
    ...complaintReview,
    key,
    nodes: complaintReview.nodes.map((node) => (node.id === 'review' ? { ...node, name } : node)),
  });
  return post(who, '', { key, kind: 'bpmn', xml });
}

it('keeps draft lists tenant-scoped and prevents deployment before validation and simulation', async () => {
  const saved = await draft('Draft review');
  expect(saved.statusCode).toBe(201);
  const { id } = saved.json<{ id: string }>();
  expect(saved.json()).toMatchObject({ status: 'draft', key });
  expect((await draft('Denied', outsider)).statusCode).toBe(403);
  expect((await post(anotherTenant, `/${id}/deploy`)).statusCode).toBe(404);
  expect((await post(outsider, `/${id}/deploy`)).statusCode).toBe(403);
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(409);
  expect((await app.inject({ url: path, headers: reviewer.headers })).json()).toEqual([
    expect.objectContaining({ id, key }),
  ]);
  expect((await app.inject({ url: path, headers: anotherTenant.headers })).json()).toEqual([]);
  expect((await app.inject({ url: path, headers: outsider.headers })).statusCode).toBe(403);
});

async function caller(person: TestPerson) {
  const access = await loadAccess(pool, {
    kind: 'user',
    subject: person.subject,
    tenantId: tenant,
    groups: [],
  });
  return { userId: person.id, correlationId: randomUUID(), access };
}

async function validateAndSubmit(id: string) {
  const requester = await caller(author);
  const target = { id, permission: 'bpm.definition.design' };
  const valid = await validateDraft(pool, requester, target);
  expect(valid).toMatchObject({ status: 'validated' });
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(409);
  const result = await simulateDraft(pool, requester, target, { approved: true });
  expect(result).toEqual({ path: ['start', 'review', 'decide', 'resolved'] });
  const requestKey = randomUUID();
  const pending = await post(author, `/${id}/deploy`, undefined, requestKey);
  expect(pending.statusCode).toBe(202);
  expect(pending.json()).toMatchObject({ id, status: 'pending_approval' });
  expect((await post(author, `/${id}/deploy`, undefined, requestKey)).json()).toEqual(
    pending.json(),
  );
}

async function deployAsReviewer(id: string) {
  const target = { id, permission: 'bpm.definition.deploy' };
  const current = await approve({ pool, engine }, await caller(reviewer), target);
  expect(current).toMatchObject({ id, status: 'deployed' });
}

async function nextTask() {
  const run = await engine.startInTenant(tenant, key);
  return (await engine.tasks(run.id))[0];
}

it('requires two users for deployment and recreates the retired version on rollback', async () => {
  const first = (await draft('Review v1')).json<{ id: string }>();
  await validateAndSubmit(first.id);
  await expect(engine.startInTenant(tenant, key)).rejects.toThrow();
  await expect(
    approve({ pool, engine }, await caller(author), {
      id: first.id,
      permission: 'bpm.definition.deploy',
    }),
  ).rejects.toMatchObject({ status: 403 });
  await deployAsReviewer(first.id);
  expect(await nextTask()).toMatchObject({ name: 'Review v1' });

  const second = (await draft('Review v2')).json<{ id: string }>();
  await validateAndSubmit(second.id);
  await deployAsReviewer(second.id);
  expect(await nextTask()).toMatchObject({ name: 'Review v2' });

  const restored = await rollback(pool, await caller(author), {
    id: first.id,
    permission: 'bpm.definition.rollback',
  });
  expect(restored).toMatchObject({ status: 'pending_approval' });
  expect(await nextTask()).toMatchObject({ name: 'Review v2' });
  await deployAsReviewer(restored.id);
  expect(await nextTask()).toMatchObject({ name: 'Review v1' });
  const outbox = await pool.query(
    "SELECT 1 FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'workflow.definition.deployed.v1'",
    [tenant],
  );
  expect(outbox.rowCount).toBe(3);
  const { rows } = await pool.query<{ action: string }>(
    "SELECT action FROM logs.audit_event WHERE tenant_id = $1 AND entity_id = $2 AND outcome = 'success' ORDER BY occurred_at",
    [tenant, first.id],
  );
  expect(rows.map((row) => row.action)).toEqual([
    'bpm.definition.draft',
    'bpm.definition.validate',
    'bpm.definition.simulate',
    'bpm.definition.request_deployment',
    'bpm.definition.approve',
    'bpm.definition.deploy',
  ]);
});
