// @integration — the definition API on migrated PostgreSQL and Flowable 7.2.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  complaintReview,
  complaintSeverity,
  supportComplaint,
  toBpmnXml,
  toDmnXml,
} from '@lavin/bpmn';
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
import { externalWorkerClient, flowableClient } from '@lavin/workflow-facade';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { Network } from 'testcontainers';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { checkQuoteRoutes, exampleDiscountPolicy } from '../../test-support/discount-workflow.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { createAuditStore } from '../audit/index.ts';
import { slaDueHandler } from '../support/index.ts';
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
  const source = (who: TestPerson) => app.inject({ url: path + '/' + id, headers: who.headers });
  expect((await source(author)).json().xml).toContain(key);
  expect((await source(outsider)).statusCode).toBe(403);
  expect((await source(anotherTenant)).statusCode).toBe(404);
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

async function validateAndSubmit(id: string) {
  const valid = await post(author, `/${id}/validate`);
  expect(valid.statusCode).toBe(200);
  expect(valid.json()).toMatchObject({ status: 'validated' });
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(409);
  const result = await post(author, `/${id}/simulate`, { variables: { approved: true } });
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ path: ['start', 'review', 'decide', 'resolved'] });
  const requestKey = randomUUID();
  const pending = await post(author, `/${id}/deploy`, undefined, requestKey);
  expect(pending.statusCode).toBe(202);
  expect(pending.json()).toMatchObject({ id, status: 'pending_approval' });
  expect((await post(author, `/${id}/deploy`, undefined, requestKey)).json()).toEqual(
    pending.json(),
  );
}

async function deployAsReviewer(id: string) {
  const current = await post(reviewer, `/${id}/approve`);
  expect(current.statusCode).toBe(200);
  expect(current.json()).toMatchObject({ id, status: 'deployed' });
}

async function nextTask() {
  const run = await engine.startInTenant(tenant, key);
  return (await engine.tasks(run.id))[0];
}

it('requires two users for deployment and recreates the retired version on rollback', async () => {
  const first = (await draft('Review v1')).json<{ id: string }>();
  await validateAndSubmit(first.id);
  await expect(engine.startInTenant(tenant, key)).rejects.toThrow();
  const selfApproval = await post(author, `/${first.id}/approve`);
  expect(selfApproval.statusCode).toBe(403);
  expect(selfApproval.json()).toMatchObject({ code: 'SECOND_APPROVER_REQUIRED' });
  await deployAsReviewer(first.id);
  expect(await nextTask()).toMatchObject({ name: 'Review v1' });

  const second = (await draft('Review v2')).json<{ id: string }>();
  await validateAndSubmit(second.id);
  await deployAsReviewer(second.id);
  expect(await nextTask()).toMatchObject({ name: 'Review v2' });

  const rollback = await post(author, `/${first.id}/rollback`);
  expect(rollback.statusCode).toBe(202);
  const restored = rollback.json<{ id: string; status: string }>();
  expect(restored.status).toBe('pending_approval');
  expect(await nextTask()).toMatchObject({ name: 'Review v2' });
  await deployAsReviewer(restored.id);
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

it('enforces each lifecycle operation’s permission and tenant boundary', async () => {
  const { id } = (await draft('Private definition')).json<{ id: string }>();
  const operations = [
    { name: 'validate' },
    { name: 'approve' },
    { name: 'rollback' },
    { name: 'simulate', body: { variables: { approved: true } } },
  ];
  for (const { name, body } of operations) {
    expect((await post(outsider, `/${id}/${name}`, body)).statusCode).toBe(403);
    expect((await post(anotherTenant, `/${id}/${name}`, body)).statusCode).toBe(404);
  }
});

it('rejects invalid source and simulation without making a draft deployable', async () => {
  const broken = await post(author, '', { key, kind: 'bpmn', xml: '<broken/>' });
  const badId = broken.json<{ id: string }>().id;
  expect((await post(author, `/${badId}/validate`)).statusCode).toBe(422);
  expect((await post(author, `/${badId}/deploy`)).statusCode).toBe(409);

  const { id } = (await draft('Valid source')).json<{ id: string }>();
  expect((await post(author, `/${id}/validate`)).statusCode).toBe(200);
  const missing = await post(author, `/${id}/simulate`, { variables: {} });
  expect(missing.statusCode).toBe(422);
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(409);
  const accepted = await post(author, `/${id}/simulate`, { variables: { approved: false } });
  expect(accepted.statusCode).toBe(200);
  expect(accepted.json()).toEqual({ path: ['start', 'review', 'decide', 'rejected'] });
});

async function deployDefinition(kind: 'bpmn' | 'dmn', definitionKey: string, xml: string) {
  const { id } = (await post(author, '', { key: definitionKey, kind, xml })).json<{ id: string }>();
  expect((await post(author, `/${id}/validate`)).statusCode).toBe(200);
  const variables =
    kind === 'dmn' ? { severity: 'critical' } : { outcome: 'resolved', confirmed: true };
  expect((await post(author, `/${id}/simulate`, { variables })).statusCode).toBe(200);
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(202);
  await deployAsReviewer(id);
}

it('routes quotes using the tenant discount limits published by a second administrator', async () => {
  await pool.query(
    "INSERT INTO sale.customer_group (tenant_id, key, name, kind) VALUES ($1, 'partners', 'شرکا', 'manual')",
    [tenant],
  );
  const xml = await exampleDiscountPolicy();
  const { id } = (await post(author, '', { key: 'DMN-DISCOUNT-APPROVAL', kind: 'dmn', xml })).json<{
    id: string;
  }>();
  expect((await post(author, `/${id}/validate`)).statusCode).toBe(200);
  expect(
    (await post(author, `/${id}/simulate`, { variables: { discountPercent: 12.5 } })).json(),
  ).toEqual({ path: ['discount-approval', 'low'] });
  expect((await post(author, `/${id}/deploy`)).statusCode).toBe(202);
  expect((await post(author, `/${id}/approve`)).statusCode).toBe(403);
  await deployAsReviewer(id);
  await checkQuoteRoutes(engine, tenant);
});

it('T-114/T-121: the complaint SLA comes from the deployed table, the timer from sla.due', async () => {
  const table = await toDmnXml(complaintSeverity());
  const broken = (
    await post(author, '', { key: 'DMN-BROKEN', kind: 'dmn', xml: table.replace('"PT1H"', 'PT1H') })
  ).json<{ id: string }>();
  const refused = await post(author, `/${broken.id}/validate`);
  expect(refused.statusCode).toBe(422);
  expect(refused.json()).toMatchObject({ code: 'INVALID_DMN' });
  await deployDefinition('dmn', 'DMN-COMPLAINT-SEVERITY', table);
  const process = { ...supportComplaint, key: 'BPM-COMPLAINT-01' };
  await deployDefinition('bpmn', process.key, await toBpmnXml(process));
  // The decision's working-time SLA reaches the `sla.due` job; the timer waits for its result.
  const jobs = externalWorkerClient(bpm.rest);
  const handler = slaDueHandler({ db: pool, tenantId: tenant });
  const sla = async (severity: string) => {
    const variables = { severity, customerGroups: [] };
    const instance = await engine.startInTenant(tenant, process.key, variables);
    const [job] = await jobs.acquire({ topic: 'sla.due', workerId: 'test', count: 1 });
    if (!job || job.processInstanceId !== instance.id) throw new Error('no sla.due job');
    const result = await handler(job);
    await jobs.complete(job.id, 'test', result);
    // Flowable continues a completed external job asynchronously.
    const timer = await vi.waitFor(
      async () => {
        const [pending] = await engine.timers(instance.id);
        if (!pending) throw new Error('no SLA timer yet');
        return pending;
      },
      { timeout: 15_000, interval: 200 },
    );
    expect(Date.parse(timer.dueDate)).toBe(Date.parse(result.slaDueAt));
    return job.variables['slaDuration'];
  };
  expect(await sla('critical')).toBe('PT1H');
  expect(await sla('low')).toBe('P3D');
  expect(await sla('unknown')).toBe('P1D');
});
