// @integration — T-610 GET /leads/{id}/timeline on real Corteza: a lead's creation and edit (from its
// audit rows, names of the changed fields only), a task, a meeting and a call asked for from its page
// with how it went, newest first, paged by cursor without repeats. Each source is filtered by the
// reader's own permission (an analyst sees the lead's history but no task, meeting or call); another
// lead's items stay out; a lead outside the scope is 404 + audit.
import { randomBytes } from 'node:crypto';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { AGENT, customer, dialedCalls } from './test-support/dialed-calls.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, denied, people, pool, tenant, teamA, issuer } = api;
afterAll(() => api.stop(), 120_000);
const manager = people.managerA;

async function newLead(name: string, phone: string) {
  const created = await call(manager, 'POST /leads', { full_name: name, phone, source: 'manual' });
  expect(created.status).toBe(201);
  return { id: String(created.body['id']), etag: created.etag };
}
const lead = await newLead('سارا احمدی', '09121234567');
const other = await newLead('رضا کریمی', '09127654321');
const edited = await call(
  manager,
  `PATCH /leads/${lead.id}`,
  { status: 'contacted', score_override: 80, score_override_reason: 'sales_review' },
  { 'if-match': lead.etag },
);
expect(edited.status).toBe(200);

const board = await pool.query<{ id: string }>(
  "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'sales', 'فروش', $2) RETURNING id",
  [tenant, teamA],
);
const column = await pool.query<{ id: string }>(
  "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام نشده', 1) RETURNING id",
  [board.rows[0]?.id],
);
const { dial, record } = await dialedCalls(pool, tenant);
const requestedAt = '2020-01-02T10:00:00Z';
for (const [id, name] of [
  [lead.id, 'سارا'],
  [other.id, 'رضا'],
] as const) {
  await pool.query(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, team_id, related_type, related_id)
     VALUES ($1, $2, $3, 'standalone', $4, $5, 'lead', $6)`,
    [tenant, board.rows[0]?.id, column.rows[0]?.id, `پیگیری ${name}`, teamA, id],
  );
  await pool.query(
    `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, team_id,
                               created_by, starts_at, ends_at)
     VALUES ($1, $2, $3, 'lead', $4, $5, $6, '2020-01-01T10:00:00Z', '2020-01-01T11:00:00Z')`,
    [tenant, randomBytes(12).toString('hex'), `جلسه با ${name}`, id, teamA, manager.id],
  );
  const request = await dial({
    by: people.agentA.id,
    related: ['lead', id],
    status: 'sent',
    requestedAt,
  });
  await record(request, [AGENT, customer('missed')]);
}

const ORDER = ['task', 'edited', 'created', 'call', 'meeting'];
const timeline = (who: typeof manager, query = '') =>
  call(who, `GET /leads/${lead.id}/timeline${query}`);
const typesOf = (body: Json) => (body['items'] as Json[]).map((item) => item['type']);

it("lists the lead's own history newest first, a call with how it went", async () => {
  const listed = await timeline(manager);
  expect(listed.status).toBe(200);
  expect(typesOf(listed.body)).toEqual(ORDER);
  const items = listed.body['items'] as Json[];
  expect(items[0]).toMatchObject({ summary: 'پیگیری سارا' });
  expect(items[1]).toMatchObject({ fields: ['status', 'score_override'] });
  expect(Object.keys(items[2] ?? {}).sort()).toEqual(['at', 'id', 'type']);
  expect(items[3]).toMatchObject({ state: 'sent', outcome: 'missed' });
  expect(items[3]).not.toHaveProperty('link');
  expect(items[4]).toMatchObject({ summary: 'جلسه با سارا' });
  expect(listed.body['next_cursor']).toBeNull();
  expect(JSON.stringify(listed.body)).not.toMatch(/9121234567|sales_review/u);
});

it('pages by cursor without repeats', async () => {
  const seen: unknown[] = [];
  let query = '?limit=2';
  for (let page = 0; page < 3; page += 1) {
    const listed = await timeline(manager, query);
    seen.push(...typesOf(listed.body));
    query = `?limit=2&cursor=${String(listed.body['next_cursor'])}`;
    if (page === 2) expect(listed.body['next_cursor']).toBeNull();
  }
  expect(seen).toEqual(ORDER);
  expect((await timeline(manager, '?cursor=not-a-cursor')).status).toBe(400);
});

it('filters each source by its own permission; a lead outside the scope is 404', async () => {
  const unit = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE id = $1',
    [teamA],
  );
  const analyst = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'analyst',
    businessUnitId: String(unit.rows[0]?.business_unit_id),
  });
  const narrow = await timeline(analyst);
  expect(narrow.status).toBe(200);
  expect(typesOf(narrow.body)).toEqual(['edited', 'created']);
  expect((await timeline(people.managerB)).status).toBe(404);
  expect(await denied(people.managerB, 'crm.lead.view')).toBeGreaterThan(0);
  expect((await timeline(people.outsider)).status).toBe(403);
});
