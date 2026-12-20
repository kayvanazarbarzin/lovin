// @integration — T-579 GET /deals/{id}/timeline on real Corteza: a deal's creation, stage move and
// edit (from its audit rows, stage names from the pinned pipeline), its quote version, a task and a
// meeting about it, newest first, paged by cursor without repeats. Each source is filtered by the
// reader's own permission (an analyst sees the deal but no quote, task or meeting); a deal outside
// the scope is 404 + audit.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes, PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { salesRoutes } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const api = await startCrmApi(({ pool, audit, crm }) => [salesRoutes({ pool, audit, crm, kek })]);
const { call, denied, people, pool, tenant, teamA, issuer } = api;
afterAll(() => api.stop(), 120_000);

const manager = people.managerA;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
const pipeline: Pipeline = {
  key: 'b2b',
  name: { fa: 'فروش سازمانی', en: 'Enterprise sales' },
  stages: [
    { id: 'new', name: { fa: 'جدید', en: 'New' }, probability: 10 },
    { id: 'proposal', name: { fa: 'پیشنهاد', en: 'Proposal' }, probability: 60 },
    { id: 'won', name: { fa: 'موفق', en: 'Won' }, probability: 100, outcome: 'won' },
  ],
  transitions: { new: ['proposal'], proposal: ['won'] },
};
const path = '/admin/settings/' + PIPELINES_KEY;
const proposed = await call(
  operator,
  `PUT ${path}`,
  { value: { pipelines: [pipeline] } },
  {
    'if-match': '0',
  },
);
const published = Number(proposed.body['version']);
expect((await call(approver, `POST ${path}/approve`, { version: published })).status).toBe(200);

const created = await call(manager, 'POST /deals', { title: 'سرور سازمانی', pipeline_key: 'b2b' });
const dealId = String(created.body['id']);
const moved = await call(manager, `POST /deals/${dealId}/transitions`, {
  target_stage_id: 'proposal',
  expected_version: created.body['version'],
});
expect(moved.status).toBe(200);
const edited = await call(
  manager,
  `PATCH /deals/${dealId}`,
  { title: 'سرور سازمانی دو', amount: 1200 },
  { 'if-match': `"${String(moved.body['version'])}"` },
);
expect(edited.status).toBe(200);
const quote = await call(
  manager,
  'POST /sales/documents',
  {
    deal_id: dealId,
    title: 'پیش‌فاکتور سرور',
    template_key: 'quote',
    paragraphs: ['متن'],
    discount_percent: 5,
  },
  { 'idempotency-key': randomUUID() },
);
expect(quote.status).toBe(201);
await pool.query(
  `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, team_id,
                             created_by, starts_at, ends_at)
   VALUES ($1, $2, 'جلسهٔ نیازسنجی', 'deal', $3, $4, $5, '2020-01-01T10:00:00Z',
           '2020-01-01T11:00:00Z')`,
  [tenant, randomBytes(12).toString('hex'), dealId, teamA, manager.id],
);
const board = await pool.query<{ id: string }>(
  "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'sales', 'فروش', $2) RETURNING id",
  [tenant, teamA],
);
const column = await pool.query<{ id: string }>(
  "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام نشده', 1) RETURNING id",
  [board.rows[0]?.id],
);
await pool.query(
  `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, team_id, related_type, related_id)
   VALUES ($1, $2, $3, 'standalone', 'ارسال پیش‌فاکتور', $4, 'deal', $5)`,
  [tenant, board.rows[0]?.id, column.rows[0]?.id, teamA, dealId],
);

const timeline = (who: typeof manager, query = '') =>
  call(who, `GET /deals/${dealId}/timeline${query}`);

it("lists the deal's own history newest first with stage names and changed fields", async () => {
  const listed = await timeline(manager);
  expect(listed.status).toBe(200);
  const items = listed.body['items'] as Json[];
  expect(items.map((item) => item['type'])).toEqual([
    'task',
    'quote',
    'edited',
    'stage',
    'created',
    'meeting',
  ]);
  expect(items[0]).toMatchObject({ summary: 'ارسال پیش‌فاکتور' });
  expect(items[1]).toMatchObject({ summary: 'پیش‌فاکتور سرور', version: 1, state: 'draft' });
  expect(items[1]?.['link']).toBe(`/sales/documents/${String(quote.body['id'])}`);
  expect(items[2]).toMatchObject({ fields: ['title', 'amount'] });
  expect(items[3]).toMatchObject({ from: 'جدید', to: 'پیشنهاد' });
  expect(items[4]).toMatchObject({ summary: 'فروش سازمانی' });
  expect(items[5]).toMatchObject({ summary: 'جلسهٔ نیازسنجی' });
  expect(listed.body['next_cursor']).toBeNull();
});

it('pages by cursor without repeats', async () => {
  const seen: string[] = [];
  let query = '?limit=2';
  for (let page = 0; page < 3; page += 1) {
    const listed = await timeline(manager, query);
    seen.push(...(listed.body['items'] as Json[]).map((item) => String(item['type'])));
    const next = listed.body['next_cursor'];
    if (page < 2) expect(typeof next).toBe('string');
    else expect(next).toBeNull();
    query = `?limit=2&cursor=${String(next)}`;
  }
  expect(seen).toEqual(['task', 'quote', 'edited', 'stage', 'created', 'meeting']);
  expect((await timeline(manager, '?cursor=not-a-cursor')).status).toBe(400);
});

it('filters each source by its own permission; a deal outside the scope is 404', async () => {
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
  expect((narrow.body['items'] as Json[]).map((item) => item['type'])).toEqual([
    'edited',
    'stage',
    'created',
  ]);
  expect((await timeline(people.managerB)).status).toBe(404);
  expect((await timeline(people.agentA)).status).toBe(404);
  expect(await denied(people.managerB, 'crm.deal.view')).toBeGreaterThan(0);
  expect((await timeline(people.outsider)).status).toBe(403);
});
