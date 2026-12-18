// @integration — T-562 on real engines (migrated Lavin DB with the real permission matrix, Flowable
// 7.2 + outbox listener): a BPM card whose engine task ended without a move on its board is closed
// (`ended_at`, `end_reason`), leaves the board, stays readable and no longer moves; a card decided
// on the board is left alone. Consumers run with handleOnce, each event delivered twice.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { complaintSeverity, supportComplaint, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import type { EventEnvelope } from '@lavin/events';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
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
import { taskProjector, tasksRoutes } from './modules/tasks/index.ts';
import { eventPump, seedOrganization, startEngine } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const projector = taskProjector({ 'BPM-COMPLAINT-01': 'support' });
let network: StartedNetwork;
let bpm: Awaited<ReturnType<typeof startEngine>>;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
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
  pool = new pg.Pool({ ...database.app, max: 8 });
  org = await seedOrganization(pool, issuer, tenant);
  const hour = { critical: 'PT1H', high: 'PT1H', medium: 'PT1H', low: 'PT1H' };
  await bpm.flowable.deploy('complaint-severity', await toDmnXml(complaintSeverity(hour)), 'dmn');
  await bpm.flowable.deploy('complaint', await toBpmnXml(supportComplaint));
  settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['support-starter', startComplaint(bpm.flowable)],
    ['support-closer', finishComplaint(bpm.flowable)],
    ['task-projector', projector],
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
    modules: [tasksRoutes({ pool, audit, engine: bpm.flowable }), supportRoutes({ pool, audit })],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([bpm?.engine.stop(), database?.container.stop()]);
  await bpm?.database.stop();
  await network?.stop();
}, 120_000);

const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: org.people.supervisor.headers,
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
};

async function openCase(title: string) {
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/cases',
    headers: org.people.agent.headers,
    payload: { title, source: 'phone' },
  });
  expect(created.statusCode).toBe(201);
  const id = String(created.json<{ id: string }>().id);
  await settle();
  return id;
}

async function closeCase(id: string) {
  const current = await call('GET', `/cases/${id}`);
  const closed = await call('POST', `/cases/${id}/close`, {
    expected_version: current.body['version'],
  });
  expect(closed.status).toBe(200);
  await settle();
}

const cardsOf = async (caseId: string) =>
  (
    await pool.query<{ id: string; task_key: string; end_reason: string | null; version: number }>(
      `SELECT id, task_key, end_reason, version::int AS version FROM task.task
        WHERE related_type = 'case' AND related_id = $1 ORDER BY created_at`,
      [caseId],
    )
  ).rows;

async function boardCards() {
  const board = await call('GET', `/tasks/boards/${org.support.id}`);
  const columns = board.body['columns'] as { tasks: { id: string }[] }[];
  return columns.flatMap((column) => column.tasks.map((task) => task.id));
}

const endedEvents = async (taskId: string) =>
  (
    await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM evnt.outbox WHERE event_type = 'task.ended.v1' AND aggregate_id = $1",
      [taskId],
    )
  ).rows[0]?.n;

describe('T-562: a card whose engine task ended off the board', () => {
  let cancelledCard = '';

  it('closing a case with its card open: cancelled, off the board, readable, not movable', async () => {
    const id = await openCase('قطعی اینترنت');
    const [card] = await cardsOf(id);
    expect(card).toMatchObject({ task_key: 'handle', end_reason: null });
    expect(await boardCards()).toContain(card?.id);
    await closeCase(id);
    const version = (card?.version ?? 0) + 1;
    expect(await cardsOf(id)).toMatchObject([{ id: card?.id, end_reason: 'cancelled', version }]);
    expect(await boardCards()).not.toContain(card?.id);
    const read = await call('GET', `/tasks/${card?.id}`);
    expect(read).toMatchObject({ status: 200, body: { end_reason: 'cancelled', version } });
    expect(Date.parse(String(read.body['ended_at']))).toBeGreaterThan(0);
    const moved = await call('POST', `/tasks/${card?.id}/transition`, {
      target_column_id: org.support.columns['resolved'],
      expected_version: version,
    });
    expect(moved).toMatchObject({ status: 409, body: { detail: 'task_ended' } });
    expect(await endedEvents(card?.id ?? '')).toBe(1);
    cancelledCard = card?.id ?? '';
  });

  it('a card decided on the board stays; the confirmation the case close completes ends', async () => {
    const id = await openCase('شارژ اشتباه');
    const [handle] = await cardsOf(id);
    const moved = await call('POST', `/tasks/${handle?.id}/transition`, {
      target_column_id: org.support.columns['resolved'],
      expected_version: handle?.version,
    });
    expect(moved.status).toBe(200);
    await settle();
    const keys = async () => (await cardsOf(id)).map((card) => [card.task_key, card.end_reason]);
    expect(await keys()).toEqual([
      ['handle', null],
      ['confirm', null],
    ]);
    await closeCase(id);
    expect(await keys()).toEqual([
      ['handle', null],
      ['confirm', 'completed'],
    ]);
    const cards = await boardCards();
    expect(cards).toContain(handle?.id);
    expect(cards).not.toContain((await cardsOf(id))[1]?.id);
  });

  it('the end event delivered again past the inbox changes nothing', async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT * FROM evnt.outbox WHERE event_type = 'bpm.task.cancelled.v1'
        AND payload->>'task_id' = (SELECT flowable_task_id FROM task.task WHERE id = $1)`,
      [cancelledCard],
    );
    const row = rows[0] ?? {};
    const event = {
      ...row,
      event_id: row['id'],
      occurred_at: (row['occurred_at'] as Date).toISOString(),
    } as unknown as EventEnvelope;
    const before = await pool.query('SELECT * FROM task.task WHERE id = $1', [cancelledCard]);
    await withClient(database.app, (client) => projector(event, client));
    const after = await pool.query('SELECT * FROM task.task WHERE id = $1', [cancelledCard]);
    expect(after.rows).toEqual(before.rows);
    expect(await endedEvents(cancelledCard)).toBe(1);
  });
});
