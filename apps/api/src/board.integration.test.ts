// @integration — T-116 board API: WIP limits enforced by the server (409, counted over all cards),
// board list, swimlane grouping and personal saved views (owner only). Standalone cards, so the
// BPM engine is never asked; it fails the test if it is.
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
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { tasksRoutes } from './modules/tasks/index.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const team = randomUUID();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let agent: TestPerson;
let colleague: TestPerson;
const board = { id: randomUUID(), todo: '', doing: '' };
const cards: string[] = [];

async function seed() {
  const unit = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'kb', 'کانبان')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'تیم')",
    [tenant, team, unit],
  );
  const person = () =>
    createPerson(pool, issuer, { tenantId: tenant, role: 'support_supervisor', teams: [team] });
  [agent, colleague] = [await person(), await person()];
  await pool.query(
    `INSERT INTO task.board (id, tenant_id, key, name, owner_team, swimlane_by)
     VALUES ($1, $2, 'ops', 'برد عملیات', $3, 'team')`,
    [board.id, tenant, team],
  );
  const column = async (key: string, position: number, wip: number | null) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO task.board_column (board_id, key, name, position, wip_limit)
         VALUES ($1, $2, $2, $3, $4) RETURNING id`,
        [board.id, key, position, wip],
      )
    ).rows[0]?.id ?? '';
  board.todo = await column('todo', 0, null);
  board.doing = await column('doing', 1, 1);
  for (const title of ['اول', 'دوم']) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, team_id)
       VALUES ($1, $2, $3, 'standalone', $4, $5) RETURNING id`,
      [tenant, board.id, board.todo, title, team],
    );
    cards.push(rows[0]?.id ?? '');
  }
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 4 });
  await seed();
  const audit = createAuditStore(pool);
  const engine = {
    complete: () => Promise.reject(new Error('standalone cards never reach the engine')),
  };
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [tasksRoutes({ pool, audit, engine })],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

const call = (who: TestPerson, method: string, url: string, payload?: unknown) =>
  app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
const move = (card: string, version = 1) =>
  call(agent, 'POST', `/tasks/${card}/transition`, {
    target_column_id: board.doing,
    expected_version: version,
  });

describe('T-116 board API', () => {
  it('WIP limit: the second card into a column of limit 1 is refused with 409', async () => {
    expect((await move(cards[0] ?? '')).statusCode).toBe(200);
    const refused = await move(cards[1] ?? '');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'TRANSITION_REJECTED',
      detail: 'wip_limit_reached',
    });
    const { rows } = await pool.query(
      'SELECT column_id, version::int FROM task.task WHERE id = $1',
      [cards[1]],
    );
    expect(rows[0]).toEqual({ column_id: board.todo, version: 1 });
  });

  it('lists boards and returns swimlane, column outcome and card team', async () => {
    expect((await call(agent, 'GET', '/tasks/boards')).json()).toEqual([
      { id: board.id, key: 'ops', name: 'برد عملیات' },
    ]);
    const body = (await call(agent, 'GET', `/tasks/boards/${board.id}`)).json();
    expect(body.swimlane_by).toBe('team');
    expect(body.lane_names).toEqual({ [team]: 'تیم' });
    expect(body.columns[1]).toMatchObject({ wip_limit: 1, outcome: null });
    expect(body.columns[1].tasks[0]).toMatchObject({ team_id: team });
    const lanes = (await call(agent, 'GET', `/tasks/boards/${board.id}?swimlane=assignee`)).json();
    expect(lanes.swimlane_by).toBe('assignee');
  });

  it('saved views belong to their owner', async () => {
    const input = { name: 'کارهای من', swimlane: 'assignee', filters: { mine: true } };
    const created = await call(agent, 'POST', `/tasks/boards/${board.id}/views`, input);
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect((await call(agent, 'POST', `/tasks/boards/${board.id}/views`, input)).statusCode).toBe(
      409,
    );
    expect((await call(agent, 'GET', `/tasks/boards/${board.id}/views`)).json()).toEqual([
      { id, ...input },
    ]);
    expect((await call(colleague, 'GET', `/tasks/boards/${board.id}/views`)).json()).toEqual([]);
    expect((await call(colleague, 'DELETE', `/tasks/views/${id}`)).statusCode).toBe(404);
    expect(
      (await call(agent, 'POST', `/tasks/boards/${randomUUID()}/views`, input)).statusCode,
    ).toBe(404);
    expect((await call(agent, 'GET', `/tasks/boards/${randomUUID()}/views`)).statusCode).toBe(404);
    expect((await call(agent, 'DELETE', `/tasks/views/${id}`)).statusCode).toBe(204);
  });
});
