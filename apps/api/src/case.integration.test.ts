// @integration — T-120 case lifecycle on real engines (migrated Lavin DB with the real permission
// matrix, Flowable 7.2 + outbox listener): scoped GET, assignment, the E2E-02 close path with
// consent/recording references, and closing a case completes or cancels its BPM instance.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { complaintSeverity, supportComplaint, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { Network, type StartedNetwork } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { finishComplaint, startComplaint, supportRoutes } from './modules/support/index.ts';
import { catalogueCheck } from './test-support/plugins.ts';
import { eventPump, seedOrganization, startEngine } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
let network: StartedNetwork;
let bpm: Awaited<ReturnType<typeof startEngine>>;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let org: Awaited<ReturnType<typeof seedOrganization>>;
let outsider: TestPerson; // support supervisor of the brand team
let settle: () => Promise<void>;

beforeAll(async () => {
  network = await new Network().start();
  [database, bpm] = await Promise.all([startLavinDatabase(), startEngine(network)]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 8 });
  org = await seedOrganization(pool, issuer, tenant);
  outsider = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'support_supervisor',
    teams: [org.teams.brand],
    businessUnitId: org.teams.unit,
  });
  const hour = { critical: 'PT1H', high: 'PT1H', medium: 'PT1H', low: 'PT1H' };
  await bpm.flowable.deploy('complaint-severity', await toDmnXml(complaintSeverity(hour)), 'dmn');
  await bpm.flowable.deploy('complaint', await toBpmnXml(supportComplaint));
  settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['support-starter', startComplaint(bpm.flowable)],
    ['support-closer', finishComplaint(bpm.flowable)],
  ]);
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
    modules: [supportRoutes({ pool, audit })],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([bpm?.engine.stop(), database?.container.stop()]);
  await bpm?.database.stop();
  await network?.stop();
}, 120_000);

const call = async (who: TestPerson, method: string, url: string, payload?: unknown) => {
  const response = await app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload: payload as object } : {}),
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
};
const version = async (id: string) =>
  Number((await call(org.people.supervisor, 'GET', `/cases/${id}`)).body['version']);

async function openCase(title: string) {
  const created = await call(org.people.agent, 'POST', '/cases', { title, source: 'phone' });
  expect(created.status).toBe(201);
  return String(created.body['id']);
}

async function recording(consented: boolean) {
  const consent = randomUUID();
  await pool.query(
    "INSERT INTO cust.consent (id, tenant_id, purpose, channel, granted, evidence) VALUES ($1, $2, 'recording', 'phone', true, '{\"call\":\"ivr\"}')",
    [consent, tenant],
  );
  const connection = randomUUID();
  await pool.query(
    "INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls) VALUES ($1, $2, $3, 'pbx', 5038, false)",
    [connection, tenant, `PBX ${connection}`],
  );
  const { rows } = await pool.query<{ id: string }>(
    `WITH c AS (INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number, callee_number, started_at)
       VALUES ($1, $2, $3, 'inbound', '+989121234567', '1000', now()) RETURNING id)
     INSERT INTO call.recording (tenant_id, call_id, storage, locator, consent_id, retain_until)
       SELECT $1, c.id, 'pbx', 'rec/1.wav', $4, now() + interval '1 year' FROM c RETURNING id`,
    [tenant, connection, randomUUID(), consented ? consent : null],
  );
  return { recordingId: rows[0]?.id ?? '', consentId: consent };
}

const instanceOf = async (caseId: string) =>
  (await pool.query('SELECT process_instance_id FROM care.ticket WHERE id = $1', [caseId])).rows[0]
    ?.process_instance_id as string | null;
const history = async (instance: string) =>
  (
    await bpm.data.query('SELECT end_time_, delete_reason_ FROM act_hi_procinst WHERE id_ = $1', [
      instance,
    ])
  ).rows[0] as { end_time_: Date | null; delete_reason_: string | null };
const denied = async (action: string, caseId: string) =>
  (
    await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM logs.audit_event WHERE action = $1 AND outcome = 'denied' AND entity_id = $2",
      [action, caseId],
    )
  ).rows[0]?.n;

describe('T-120: case lifecycle', () => {
  let caseId = '';

  it('GET /cases/{id} holds scope: cross-team or not assigned → 404 + audit', async () => {
    caseId = await openCase('خرابی دستگاه');
    await settle();
    const own = await call(org.people.agent, 'GET', `/cases/${caseId}`);
    expect(own).toMatchObject({ status: 200, body: { status: 'assigned', source: 'phone' } });
    expect((await call(org.people.supervisor, 'GET', `/cases/${caseId}`)).status).toBe(200);
    expect((await call(org.people.otherAgent, 'GET', `/cases/${caseId}`)).status).toBe(404);
    expect((await call(outsider, 'GET', `/cases/${caseId}`)).status).toBe(404);
    expect(await denied('support.case.view', caseId)).toBe(2);
  });

  it('assignment: team members only, version checked, agents and other teams refused', async () => {
    const current = await version(caseId);
    const to = (person: TestPerson, expected = current) => ({
      assignee_id: person.id,
      expected_version: expected,
    });
    const path = `/cases/${caseId}/assign`;
    expect((await call(org.people.agent, 'POST', path, to(org.people.otherAgent))).status).toBe(
      403,
    );
    expect((await call(outsider, 'POST', path, to(org.people.otherAgent))).status).toBe(404);
    // Both the agent's 403 (no permission) and the other team's 404 (out of scope) are audited.
    expect(await denied('support.case.assign', caseId)).toBe(2);
    expect(await call(org.people.supervisor, 'POST', path, to(org.people.brand))).toMatchObject({
      status: 409,
      body: { detail: 'assignee_not_in_team' },
    });
    const stale = to(org.people.otherAgent, current - 1);
    expect((await call(org.people.supervisor, 'POST', path, stale)).status).toBe(412);
    const assigned = await call(org.people.supervisor, 'POST', path, to(org.people.otherAgent));
    expect(assigned).toMatchObject({
      status: 200,
      body: { assignee_id: org.people.otherAgent.id },
    });
    expect((await call(org.people.otherAgent, 'GET', `/cases/${caseId}`)).status).toBe(200);
    expect((await call(org.people.agent, 'GET', `/cases/${caseId}`)).status).toBe(404);
  });

  it('E2E-02 close path: resolved case closes with a consented recording; BPM completes', async () => {
    const instance = (await instanceOf(caseId)) ?? '';
    const [handle] = await bpm.flowable.tasks(instance);
    await bpm.flowable.complete(handle?.id ?? '', { outcome: 'resolved' });
    const path = `/cases/${caseId}/close`;
    const bare = await recording(false);
    const refused = await call(org.people.otherAgent, 'POST', path, {
      expected_version: await version(caseId),
      recording_id: bare.recordingId,
    });
    expect(refused).toMatchObject({ status: 409, body: { detail: 'recording_without_consent' } });
    expect((await call(outsider, 'POST', path, { expected_version: 1 })).status).toBe(404);
    const consented = await recording(true);
    const closed = await call(org.people.otherAgent, 'POST', path, {
      expected_version: await version(caseId),
      resolution: 'قطعه تعویض شد',
      recording_id: consented.recordingId,
    });
    expect(closed).toMatchObject({
      status: 200,
      body: { status: 'closed', recording_id: consented.recordingId },
    });
    const again = { expected_version: await version(caseId) };
    expect((await call(org.people.supervisor, 'POST', path, again)).body['code']).toBe(
      'CASE_CLOSED',
    );
    await settle();
    expect(await bpm.flowable.tasks(instance)).toEqual([]);
    expect(await bpm.flowable.endEvents(instance)).toContain('closed');
    expect((await history(instance)).delete_reason_).toBeNull();
  });

  it('closing a case still being handled cancels its BPM instance', async () => {
    const id = await openCase('پاسخ‌ندادن پشتیبانی');
    await settle();
    const closed = await call(org.people.supervisor, 'POST', `/cases/${id}/close`, {
      expected_version: await version(id),
    });
    expect(closed.status).toBe(200);
    await settle();
    const instance = (await instanceOf(id)) ?? '';
    expect(await bpm.flowable.tasks(instance)).toEqual([]);
    const ended = await history(instance);
    expect(ended.end_time_).not.toBeNull();
    expect(ended.delete_reason_).toBe('case_closed');
  });

  it('a case closed before its process started never starts one', async () => {
    const id = await openCase('ثبت تکراری');
    const closed = await call(org.people.agent, 'POST', `/cases/${id}/close`, {
      expected_version: 1,
    });
    expect(closed.status).toBe(200);
    await settle();
    expect(await instanceOf(id)).toBeNull();
    const started = await bpm.data.query(
      'SELECT count(*)::int AS n FROM act_hi_procinst WHERE business_key_ = $1',
      [id],
    );
    expect(started.rows[0]?.n).toBe(0);
  });

  it('writes case.assigned and case.closed as the plugin event catalogue states (T-546)', async () => {
    for (const type of ['case.assigned.v1', 'case.closed.v1'] as const) {
      const contract = await catalogueCheck(pool, tenant, type);
      expect(contract.checked).toBeGreaterThan(0);
      expect(contract.refused).toEqual([]);
    }
  });
});
