// @integration — T-025 vertical slice E2E-02 on real engines: migrated Lavin DB with the real
// permission matrix, Flowable 7.2 + outbox listener, the API over HTTP (SSE needs a socket).
// call → screen pop → POST /cases → case.created.v1 → BPM complaint (SLA 1 min) → task on the
// support board via SSE → escalation once (AT-07) → kanban transition accepted / refused by the
// engine (AT-06) → audit trail. Consumers run with handleOnce, each event delivered twice.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  complaintSeverity,
  contentApproval,
  supportComplaint,
  toBpmnXml,
  toDmnXml,
} from '@lavin/bpmn';
import {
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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { escalateOnTimer, startComplaint, supportRoutes } from './modules/support/index.ts';
import { taskProjector, tasksRoutes } from './modules/tasks/index.ts';
import { eventPump, nextEvent, seedOrganization, startEngine } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
let network: StartedNetwork;
let bpm: Awaited<ReturnType<typeof startEngine>>;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let org: Awaited<ReturnType<typeof seedOrganization>>;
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
  pool = new pg.Pool({ ...database.app, max: 12 });
  org = await seedOrganization(pool, issuer, tenant);
  // One-minute SLA for every severity, so AT-07 can watch the escalation (T-114: SLA from DMN;
  // T-121: working time on the tenant's 24/7 calendar).
  const minute = { critical: 'PT1M', high: 'PT1M', medium: 'PT1M', low: 'PT1M' };
  await bpm.flowable.deploy('complaint-severity', await toDmnXml(complaintSeverity(minute)), 'dmn');
  await bpm.flowable.deploy('complaint', await toBpmnXml(supportComplaint));
  await bpm.flowable.deploy('content', await toBpmnXml(contentApproval));
  settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['support-starter', startComplaint(bpm.flowable)],
    ['support-sla', escalateOnTimer()],
    [
      'task-projector',
      taskProjector({ 'BPM-COMPLAINT-01': 'support', 'BPM-CONTENT-01': 'content' }),
    ],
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
    modules: [
      tasksRoutes({ pool, audit, engine: bpm.flowable }),
      supportRoutes({ pool, audit }),
      ctiRoutes({ pool, audit }),
    ],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/v1`;
}, 900_000);

afterAll(async () => {
  await app?.close();
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([bpm?.engine.stop(), database?.container.stop()]);
  await bpm?.database.stop();
  await network?.stop();
}, 120_000);

const api = (who: TestPerson, path: string, init: RequestInit = {}) =>
  fetch(base + path, {
    ...init,
    headers: { ...who.headers, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
const post = (who: TestPerson, path: string, body: unknown) =>
  api(who, path, { method: 'POST', body: JSON.stringify(body) });

async function boardTasks(who: TestPerson, boardId: string) {
  const board = (await (await api(who, `/tasks/boards/${boardId}`)).json()) as {
    columns: { id: string; tasks: { id: string; title: string; version: number }[] }[];
  };
  return board.columns.flatMap((column) =>
    column.tasks.map((task) => ({ ...task, column: column.id })),
  );
}

describe('E2E-02: call → case → BPM → board → escalation', () => {
  let caseId = '';
  let taskId = '';

  it('screen pop shows the matched contact to the call’s agent only', async () => {
    const connection = randomUUID();
    await pool.query(
      "INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls) VALUES ($1, $2, 'PBX', 'pbx-a', 5038, false)",
      [connection, tenant],
    );
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number, callee_number, started_at, agent_user_id) VALUES ($1, $2, '1732700000.1', 'inbound', '+989121234567', '1000', now(), $3) RETURNING id",
      [tenant, connection, org.people.agent.id],
    );
    await pool.query(
      "INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type, identity_value, confidence, verification, linked_by) VALUES ($1, 'crm-contact-42', 'phone', '+989121234567', 0.95, 'agent_confirmed', 'test')",
      [tenant],
    );
    const pop = await api(org.people.agent, `/cti/calls/${rows[0]?.id}`);
    expect(pop.status).toBe(200);
    expect(await pop.json()).toMatchObject({
      caller_number: '+989121234567',
      match: { contact_id: 'crm-contact-42', confidence: 0.95 },
    });
    expect((await api(org.people.otherAgent, `/cti/calls/${rows[0]?.id}`)).status).toBe(404);
  });

  it('a case starts the complaint process; its task reaches the support board over SSE', async () => {
    const stream = await api(org.people.supervisor, `/tasks/boards/${org.support.id}/stream`);
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    if (!reader) throw new Error('no SSE body');
    try {
      const created = await post(org.people.agent, '/cases', {
        title: 'تأخیر در تحویل سفارش',
        source: 'phone',
        source_ref: 'call-1',
        crm_contact_id: 'crm-contact-42',
      });
      expect(created.status).toBe(201);
      caseId = ((await created.json()) as { id: string }).id;
      await settle();
      taskId = (await nextEvent(reader, (task) => task.title === 'رسیدگی به شکایت')).id;
    } finally {
      await reader.cancel();
    }
    const ticket = (
      await pool.query('SELECT status, process_instance_id FROM care.ticket WHERE id = $1', [
        caseId,
      ])
    ).rows[0];
    expect(ticket).toMatchObject({ status: 'assigned', process_instance_id: expect.any(String) });
    expect(
      (await boardTasks(org.people.supervisor, org.support.id)).map((task) => task.title),
    ).toEqual(['رسیدگی به شکایت']);
    expect(await boardTasks(org.people.agent, org.support.id)).toEqual([]); // agents see assigned tasks only
  });

  it('AT-07: the 1-minute SLA escalates once and notifies the supervisors once', async () => {
    // T-121: the timer waits for the due instant computed on the tenant's (24/7) calendar.
    const opened = (
      await pool.query<{ created_at: Date; process_instance_id: string }>(
        'SELECT created_at, process_instance_id FROM care.ticket WHERE id = $1',
        [caseId],
      )
    ).rows[0];
    const [timer] = await bpm.flowable.timers(opened?.process_instance_id ?? '');
    const dueAt = (opened?.created_at.getTime() ?? 0) + 60_000;
    expect(Date.parse(timer?.dueDate ?? '')).toBe(dueAt);
    const status = async () =>
      (await pool.query('SELECT status FROM care.ticket WHERE id = $1', [caseId])).rows[0]?.status;
    await vi.waitFor(
      async () => {
        await settle();
        expect(await status()).toBe('awaiting_supervisor');
      },
      { timeout: 150_000, interval: 2_000 },
    );
    await settle();
    const count = async (sql: string) =>
      (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [caseId])).rows[0]
        ?.n;
    expect(
      await count(
        "evnt.outbox WHERE event_type = 'notification.requested.v1' AND payload->>'case_id' = $1",
      ),
    ).toBe(1);
    expect(
      await count("logs.audit_event WHERE action = 'support.case.escalate' AND entity_id = $1"),
    ).toBe(1);
    const escalated = await pool.query<{ occurred_at: Date }>(
      "SELECT occurred_at FROM logs.audit_event WHERE action = 'support.case.escalate' AND entity_id = $1",
      [caseId],
    );
    expect(escalated.rows[0]?.occurred_at.getTime()).toBeGreaterThanOrEqual(dueAt);
    const titles = (await boardTasks(org.people.supervisor, org.support.id))
      .map((task) => task.title)
      .sort();
    expect(titles).toEqual(['بررسی سرپرست', 'رسیدگی به شکایت']);
  }, 200_000); // a 1-minute timer plus the engine's timer acquisition outlasts the default

  it('the supervisor resolves the case task by dragging it to “resolved”', async () => {
    const task = (await boardTasks(org.people.supervisor, org.support.id)).find(
      (item) => item.id === taskId,
    );
    const moved = await post(org.people.supervisor, `/tasks/${taskId}/transition`, {
      target_column_id: org.support.columns['resolved'],
      expected_version: task?.version,
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({
      column_id: org.support.columns['resolved'],
      version: (task?.version ?? 0) + 1,
    });
    const { rows } = await pool.query<{ process_instance_id: string }>(
      'SELECT process_instance_id FROM care.ticket WHERE id = $1',
      [caseId],
    );
    const open = await bpm.flowable.tasks(rows[0]?.process_instance_id ?? '');
    // T-118: a resolved complaint waits for the customer's confirmation before it closes.
    expect(open.map((item) => item.taskDefinitionKey).sort()).toEqual(['confirm', 'supervise']);
  });
});

describe('AT-06: the BPM engine refuses an illegal drag; nothing moves', () => {
  it('in review → published is refused (409), → reviewed is accepted', async () => {
    const context = {
      lavinTeamId: org.teams.brand,
      lavinRelatedType: 'content',
      lavinRelatedId: 'post-7',
    };
    await bpm.flowable.start(contentApproval.key, context, 'post-7');
    await settle();
    const [card] = await boardTasks(org.people.brand, org.content.id);
    expect(card).toMatchObject({ title: 'بازبینی محتوا', column: org.content.columns['awaiting'] });
    const drag = (target: string, version: number) =>
      post(org.people.brand, `/tasks/${card?.id}/transition`, {
        target_column_id: org.content.columns[target],
        expected_version: version,
      });
    const refused = await drag('published', card?.version ?? 0);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'TRANSITION_REJECTED',
      detail: 'outcome_not_allowed_by_process',
    });
    expect((await boardTasks(org.people.brand, org.content.id))[0]).toMatchObject({
      column: org.content.columns['awaiting'],
      version: card?.version,
    });
    expect((await drag('reviewed', (card?.version ?? 0) + 5)).status).toBe(412);
    expect((await drag('reviewed', card?.version ?? 0)).status).toBe(200);
    await settle();
    const titles = (await boardTasks(org.people.brand, org.content.id))
      .map((task) => task.title)
      .sort();
    expect(titles).toEqual(['بازبینی محتوا', 'تأیید برند و حقوقی']);
    const attempts = await pool.query(
      'SELECT result, reason FROM task.transition WHERE task_id = $1 ORDER BY id',
      [card?.id],
    );
    expect(attempts.rows).toEqual([
      { result: 'rejected', reason: 'outcome_not_allowed_by_process' },
      { result: 'accepted', reason: null },
    ]);
  });

  it('the audit trail has the case, escalation and every transition attempt', async () => {
    const { rows } = await pool.query(
      "SELECT action, outcome, count(*)::int AS n FROM logs.audit_event WHERE tenant_id = $1 AND action IN ('support.case.create', 'support.case.escalate', 'tasks.task.transition') GROUP BY 1, 2 ORDER BY 1, 2",
      [tenant],
    );
    expect(rows).toEqual([
      { action: 'support.case.create', outcome: 'success', n: 1 },
      { action: 'support.case.escalate', outcome: 'success', n: 1 },
      { action: 'tasks.task.transition', outcome: 'denied', n: 1 },
      { action: 'tasks.task.transition', outcome: 'success', n: 2 },
    ]);
  });
});
