// @integration — T-106 on real Corteza: `09121234567` and `+989121234567` are reported as duplicate
// candidates and never merged on their own; a merge then its rollback restores both leads and the
// task linked to the merged one; both actions are audited.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, teamA } = api;
afterAll(() => api.stop(), 120_000);

const lead = async (body: Json) => {
  const created = await call(people.managerA, 'POST /leads', { source: 'phone', ...body });
  expect(created.status).toBe(201);
  return created.body;
};

async function linkedTask(leadId: string) {
  const board = randomUUID();
  await pool.query(
    "INSERT INTO task.board (id, tenant_id, key, name, owner_team) VALUES ($1, $2, $3, 'فروش', $4)",
    [board, tenant, `sales-${board}`, teamA],
  );
  const { rows } = await pool.query<{ id: string }>(
    `WITH col AS (INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 0) RETURNING id)
     INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, related_type, related_id)
     SELECT $2, $1, col.id, 'standalone', 'پیگیری', 'lead', $3 FROM col RETURNING id`,
    [board, tenant, leadId],
  );
  return rows[0]?.id ?? '';
}

const relatedOf = async (taskId: string) =>
  (
    await pool.query<{ related_id: string }>('SELECT related_id FROM task.task WHERE id = $1', [
      taskId,
    ])
  ).rows[0]?.related_id;
const audited = async (action: string) =>
  Number(
    (
      await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM logs.audit_event WHERE tenant_id = $1 AND action = $2 AND outcome = 'success'",
        [tenant, action],
      )
    ).rows[0]?.n,
  );

describe('T-106 duplicates, merge and rollback', () => {
  it('09121234567 and +989121234567 are candidates; nothing is merged automatically', async () => {
    const first = await lead({ full_name: 'مریم احمدی', phone: '09121234567' });
    const second = await lead({ full_name: 'م. احمدی', phone: '+989121234567' });
    expect(second['phone']).toBe('+989121234567');
    expect(second['duplicate_candidates']).toEqual([{ id: first['id'], confidence: 0.95 }]);
    const read = await call(people.managerA, `GET /leads/${String(first['id'])}`);
    expect(read.body['duplicate_candidates']).toEqual([{ id: second['id'], confidence: 0.95 }]);
    expect((await call(people.managerA, `GET /leads/${String(second['id'])}`)).status).toBe(200);
  });

  it('merge then rollback restores both leads and the moved task; both audited', async () => {
    const kept = await lead({ full_name: 'سارا کریمی', phone: '09351112233' });
    const merged = await lead({
      full_name: 'سارا',
      email: 'sara@example.com',
      company_name: 'آرین',
    });
    const task = await linkedTask(String(merged['id']));
    const body = {
      duplicate_ids: [merged['id']],
      field_resolution: { email: merged['id'], company_name: merged['id'] },
    };
    expect(
      (await call(people.agentA, `POST /leads/${String(kept['id'])}/merge`, body)).status,
    ).toBe(403);
    expect(
      (await call(people.managerB, `POST /leads/${String(kept['id'])}/merge`, body)).status,
    ).toBe(404);
    const result = await call(people.managerA, `POST /leads/${String(kept['id'])}/merge`, body);
    expect(result.status).toBe(200);
    expect(result.body['lead']).toMatchObject({
      email: 'sara@example.com',
      company_name: 'آرین',
      full_name: 'سارا کریمی',
    });
    expect((await call(people.managerA, `GET /leads/${String(merged['id'])}`)).status).toBe(404);
    expect(await relatedOf(task)).toBe(kept['id']);
    expect(await audited('crm.lead.merge')).toBe(1);

    const rollback = `POST /leads/merges/${String(result.body['merge_id'])}/rollback`;
    const undone = await call(people.managerA, rollback);
    expect(undone).toMatchObject({ status: 200, body: { status: 'rolled_back' } });
    const keptNow = await call(people.managerA, `GET /leads/${String(kept['id'])}`);
    expect(keptNow.body).toMatchObject({ full_name: 'سارا کریمی', phone: '+989351112233' });
    expect(keptNow.body).not.toHaveProperty('email');
    expect(keptNow.body).not.toHaveProperty('company_name');
    const mergedNow = await call(people.managerA, `GET /leads/${String(merged['id'])}`);
    expect(mergedNow.body).toMatchObject({ email: 'sara@example.com', company_name: 'آرین' });
    expect(await relatedOf(task)).toBe(merged['id']);
    expect(await audited('crm.lead.merge_rollback')).toBe(1);
    expect((await call(people.managerA, rollback)).status).toBe(409);
    const events = await pool.query(
      'SELECT event_type FROM evnt.outbox WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY occurred_at',
      [tenant, result.body['merge_id']],
    );
    expect(events.rows.map((row: Json) => row['event_type'])).toEqual([
      'lead.merged.v1',
      'lead.merge_rolled_back.v1',
    ]);
  });

  it('a field that cannot be merged → 422', async () => {
    const [a, b] = [await lead({ full_name: 'الف' }), await lead({ full_name: 'ب' })];
    const refused = await call(people.managerA, `POST /leads/${String(a['id'])}/merge`, {
      duplicate_ids: [b['id']],
      field_resolution: { owner_user_id: b['id'] },
    });
    expect(refused).toMatchObject({ status: 422, body: { code: 'MERGE_INVALID' } });
  });
});
