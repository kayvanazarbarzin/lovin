// @integration — T-119 lead/cycle time report: numbers equal a hand-computed fixture (rejected
// moves, unfinished cards and cards finished before the period ignored) and cross-team data stays
// hidden from a team-scoped supervisor.
import { randomUUID } from 'node:crypto';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caller, startBoardApi, type BoardApi } from './test-support/board.ts';

disableRyukOnWindows();
const HOUR = 3_600_000;
const T0 = new Date('2026-10-01T00:00:00Z');
const at = (hours: number) => new Date(T0.getTime() + hours * HOUR);
const period = `from=${T0.toISOString()}&to=${at(24).toISOString()}`;
let api: BoardApi;
let manager: ReturnType<typeof caller>;

async function card(team: string, column: string, createdHours: number) {
  const { rows } = await api.pool.query<{ id: string }>(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, team_id, created_at)
     VALUES ($1, $2, $3, 'standalone', 'کارت', $4, $5) RETURNING id`,
    [api.tenant, api.board.id, column, team, at(createdHours)],
  );
  return rows[0]?.id ?? '';
}

async function move(
  task: string,
  [from, to]: [string, string],
  hours: number,
  result = 'accepted',
) {
  await api.pool.query(
    `INSERT INTO task.transition (task_id, from_column, to_column, actor_id, result, correlation_id, at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [task, from, to, api.people.lead.id, result, randomUUID(), at(hours)],
  );
}

/** A1 3 h lead / 2 h cycle, A2 6 h / 4 h (one rejected move), B1 10 h / 0 h, A3 unfinished,
 *  A4 finished before the period. */
async function seedFixture() {
  const { todo, doing, done } = api.board;
  const { a, b } = api.teams;
  const a1 = await card(a, done, 0);
  await move(a1, [todo, doing], 1);
  await move(a1, [doing, done], 3);
  const a2 = await card(a, done, 0);
  await move(a2, [todo, doing], 2);
  await move(a2, [doing, done], 3, 'rejected');
  await move(a2, [doing, done], 6);
  const b1 = await card(b, done, 0);
  await move(b1, [todo, done], 10);
  const a3 = await card(a, doing, 0);
  await move(a3, [todo, doing], 1);
  const a4 = await card(a, done, -240);
  await move(a4, [todo, done], -216);
}

beforeAll(async () => {
  api = await startBoardApi();
  const admin = await createPerson(api.pool, api.issuer, {
    tenantId: api.tenant,
    role: 'process_admin',
  });
  manager = caller(api, admin);
  await seedFixture();
}, 300_000);

afterAll(async () => {
  await api?.stop();
});

const report = (who: ReturnType<typeof caller>, query = period) =>
  who('GET', `/reports/tasks/flow?board_id=${api.board.id}&${query}`);
const stats = (avg: number, p50: number, p85: number) => ({
  avg_seconds: avg,
  p50_seconds: p50,
  p85_seconds: p85,
});
const columns = (body: {
  by_column: { key: string; samples: number; avg_seconds: number | null }[];
}) => body.by_column.map(({ key, samples, avg_seconds }) => ({ key, samples, avg_seconds }));

describe('T-119 flow report', () => {
  it('denies a signed-in user without task view permission', async () => {
    const user = await createPerson(api.pool, api.issuer, {
      tenantId: api.tenant,
      role: 'security_admin',
    });
    expect((await report(caller(api, user))).statusCode).toBe(403);
  });

  it('equals the fixture for a tenant-wide viewer', async () => {
    const response = await report(manager);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.completed).toBe(3);
    expect(body.lead_time).toEqual(stats(22_800, 21_600, 31_680));
    expect(body.cycle_time).toEqual(stats(7_200, 7_200, 12_240));
    expect(body.by_team).toEqual([
      expect.objectContaining({
        team_id: api.teams.a,
        completed: 2,
        lead_time: stats(16_200, 16_200, 19_980),
        cycle_time: stats(10_800, 10_800, 13_320),
      }),
      expect.objectContaining({
        team_id: api.teams.b,
        completed: 1,
        lead_time: stats(36_000, 36_000, 36_000),
        cycle_time: stats(0, 0, 0),
      }),
    ]);
    expect(columns(body)).toEqual([
      { key: 'todo', samples: 4, avg_seconds: 12_600 },
      { key: 'doing', samples: 2, avg_seconds: 10_800 },
    ]);
  });

  it('hides other teams from a team-scoped supervisor', async () => {
    const own = (await report(caller(api, api.people.lead))).json();
    expect(own.completed).toBe(2);
    expect(own.lead_time).toEqual(stats(16_200, 16_200, 19_980));
    expect(own.by_team.map((row: { team_id: string }) => row.team_id)).toEqual([api.teams.a]);
    expect(columns(own)).toEqual([
      { key: 'todo', samples: 3, avg_seconds: 4_800 },
      { key: 'doing', samples: 2, avg_seconds: 10_800 },
    ]);
    const other = (await report(caller(api, api.people.outsider))).json();
    expect(other.completed).toBe(1);
    expect(other.cycle_time).toEqual(stats(0, 0, 0));
    expect(other.by_team.map((row: { team_id: string }) => row.team_id)).toEqual([api.teams.b]);
    expect(columns(other)).toEqual([
      { key: 'todo', samples: 1, avg_seconds: 36_000 },
      { key: 'doing', samples: 0, avg_seconds: null },
    ]);
  });

  it('an empty period has no numbers; unknown board 404; reversed period 400', async () => {
    const empty = (
      await report(manager, `from=${at(48).toISOString()}&to=${at(72).toISOString()}`)
    ).json();
    expect(empty).toMatchObject({ completed: 0, lead_time: null, cycle_time: null, by_team: [] });
    const unknown = await manager('GET', `/reports/tasks/flow?board_id=${randomUUID()}&${period}`);
    expect(unknown.statusCode).toBe(404);
    const reversed = await report(manager, `from=${at(24).toISOString()}&to=${T0.toISOString()}`);
    expect(reversed.statusCode).toBe(400);
  });
});
