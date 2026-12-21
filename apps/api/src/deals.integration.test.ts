// @integration — SALE-005/006 (T-109): versioned pipelines, guarded deal moves and the deal board on
// real Corteza and PostgreSQL; a deal names the lead it came from (T-329) and links only a contact
// and an account its creator can see (T-577); a single deal, its board card and a single lead name
// their owner (T-592).
import { randomUUID } from 'node:crypto';
import { startProjector } from '@lavin/crm-adapter';
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { catalogueCheck } from './test-support/plugins.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, issuer, projection } = api;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
const projector = startProjector({ ...projection, entities: ['deal'], intervalMs: 300 });
afterAll(async () => {
  await projector.stop();
  await api.stop();
}, 120_000);

const sales = people.managerA;
const stages = {
  new: { id: 'new', name: 'جدید', probability: 10 },
  qualified: { id: 'qualified', name: 'واجد شرایط', probability: 30 },
  proposal: { id: 'proposal', name: 'پیشنهاد', probability: 60, requiresNote: true },
  won: { id: 'won', name: 'موفق', probability: 100, outcome: 'won' as const },
  lost: { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' as const },
};
const v1: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [stages.new, stages.qualified, stages.proposal, stages.won, stages.lost],
  transitions: {
    new: ['qualified', 'lost'],
    qualified: ['proposal', 'lost'],
    proposal: ['won', 'lost'],
  },
};
// v2 drops the qualification stage: new deals go straight to a proposal.
const v2: Pipeline = {
  ...v1,
  stages: [stages.new, stages.proposal, stages.won, stages.lost],
  transitions: { new: ['proposal', 'lost'], proposal: ['won', 'lost'] },
};

async function publish(pipeline: Pipeline, active: number) {
  const path = '/admin/settings/' + PIPELINES_KEY;
  const value = { pipelines: [pipeline] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': String(active) });
  expect(proposed.status).toBe(202);
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
  return version;
}

async function createDeal(title: string) {
  const created = await call(sales, 'POST /deals', { title, pipeline_key: 'b2b', amount: 1000 });
  expect(created.status).toBe(201);
  return created.body;
}

const move = (deal: Json, body: Json, who = sales) =>
  call(who, `POST /deals/${String(deal['id'])}/transitions`, body);

async function stageEvents(dealId: unknown) {
  const { rows } = await pool.query<{ event_type: string; aggregate_version: string }>(
    `SELECT event_type, aggregate_version FROM evnt.outbox
      WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type LIKE 'deal.%'
      ORDER BY occurred_at, aggregate_version, event_type`,
    [tenant, dealId],
  );
  return rows.map((row) => [row.event_type, Number(row.aggregate_version)]);
}

const firstVersion = await publish(v1, 0);

it('SALE-005 refuses an illegal stage jump with 409 and the reason, and audits it', async () => {
  const deal = await createDeal('قرارداد پشتیبانی');
  expect(deal).toMatchObject({ stage_id: 'new', pipeline_version: firstVersion });
  const version = Number(deal['version']);
  const jump = await move(deal, { target_stage_id: 'won', expected_version: version });
  expect(jump.status).toBe(409);
  expect(jump.body).toMatchObject({
    code: 'TRANSITION_REJECTED',
    detail: 'stage_jump_not_allowed',
  });
  const lost = await move(deal, { target_stage_id: 'lost', expected_version: version });
  expect(lost.body).toMatchObject({ code: 'TRANSITION_REJECTED', detail: 'lost_reason_required' });
  const stale = await move(deal, { target_stage_id: 'qualified', expected_version: version + 1 });
  expect(stale.status).toBe(412);
  const valid = { target_stage_id: 'qualified', expected_version: version };
  expect((await move(deal, valid, people.managerB)).status).toBe(404);
  expect((await move(deal, valid, people.outsider)).status).toBe(403);
  const { rows } = await pool.query<{ changes: Json }>(
    `SELECT changes FROM logs.audit_event WHERE tenant_id = $1 AND entity_id = $2
        AND action = 'crm.deal.transition' AND outcome = 'denied' AND changes ? 'refusal'
      ORDER BY occurred_at`,
    [tenant, deal['id']],
  );
  expect(rows.map((row) => row.changes['refusal'])).toEqual([
    'stage_jump_not_allowed',
    'lost_reason_required',
  ]);
  expect(await stageEvents(deal['id'])).toEqual([]);
});

it('SALE-005 emits deal.stage_changed.v1 with increasing aggregate_version', async () => {
  const deal = await createDeal('راه‌اندازی مرکز تماس');
  const qualified = await move(deal, {
    target_stage_id: 'qualified',
    expected_version: deal['version'],
  });
  expect(qualified.status).toBe(200);
  const note = await move(qualified.body, {
    target_stage_id: 'proposal',
    expected_version: qualified.body['version'],
  });
  expect(note.body).toMatchObject({ detail: 'note_required' });
  const proposal = await move(qualified.body, {
    target_stage_id: 'proposal',
    expected_version: qualified.body['version'],
    note: 'پیشنهاد قیمت ارسال شد',
  });
  const won = await move(proposal.body, {
    target_stage_id: 'won',
    expected_version: proposal.body['version'],
  });
  expect(won.body).toMatchObject({ stage_id: 'won' });
  const versions = [qualified, proposal, won].map((step) => Number(step.body['version']));
  expect(versions).toEqual([...versions].sort((a, b) => a - b));
  expect(new Set(versions).size).toBe(3);
  expect(await stageEvents(deal['id'])).toEqual([
    ['deal.stage_changed.v1', versions[0]],
    ['deal.stage_changed.v1', versions[1]],
    ['deal.stage_changed.v1', versions[2]],
    ['deal.won.v1', versions[2]],
  ]);
  for (const type of ['deal.stage_changed.v1', 'deal.won.v1'] as const) {
    const contract = await catalogueCheck(pool, tenant, type); // T-546
    expect(contract.checked).toBeGreaterThan(0);
    expect(contract.refused).toEqual([]);
  }
  const closed = await move(won.body, {
    target_stage_id: 'lost',
    expected_version: won.body['version'],
    lost_reason: 'لغو',
  });
  expect(closed.body).toMatchObject({ detail: 'deal_closed' });
  expect(await stageHistory(deal['id'])).toEqual([
    { from_stage: 'new', to_stage: 'qualified', version: versions[0] },
    { from_stage: 'qualified', to_stage: 'proposal', version: versions[1] },
    { from_stage: 'proposal', to_stage: 'won', version: versions[2] },
  ]);
});

async function stageHistory(dealId: unknown) {
  const { rows } = await pool.query<{ changes: Json }>(
    `SELECT changes FROM logs.audit_event WHERE tenant_id = $1 AND entity_id = $2
        AND action = 'crm.deal.transition' AND outcome = 'success' ORDER BY occurred_at`,
    [tenant, dealId],
  );
  return rows.map((row) => row.changes);
}

it('SALE-005 keeps deals on pipeline v1 working after v2 is published', async () => {
  const old = await createDeal('توسعه سامانه');
  const secondVersion = await publish(v2, firstVersion);
  const fresh = await createDeal('خرید مجوز');
  expect(fresh).toMatchObject({ pipeline_version: secondVersion, stage_id: 'new' });
  const freshMove = { target_stage_id: 'qualified', expected_version: fresh['version'] };
  expect((await move(fresh, freshMove)).body).toMatchObject({ detail: 'unknown_stage' });
  const oldMove = await move(old, {
    target_stage_id: 'qualified',
    expected_version: old['version'],
  });
  expect(oldMove.status).toBe(200);
  expect(oldMove.body).toMatchObject({ stage_id: 'qualified', pipeline_version: firstVersion });
  const direct = await move(fresh, {
    target_stage_id: 'proposal',
    expected_version: fresh['version'],
    note: 'جلسه معرفی برگزار شد',
  });
  expect(direct.status).toBe(200);
  await expectBoard(oldMove.body, direct.body, secondVersion);
});

async function expectBoard(old: Json, fresh: Json, published: number) {
  type Column = { id: string; deals: Json[] };
  const columnOf = (board: Json, id: string) =>
    (board['columns'] as Column[]).find((column) => column.id === id);
  await expect
    .poll(
      async () => {
        const board = (await call(sales, 'GET /deals/boards/b2b')).body;
        return {
          version: board['version'],
          qualified: columnOf(board, 'qualified')?.deals.find((item) => item['id'] === old['id']),
          proposal: columnOf(board, 'proposal')?.deals.find((item) => item['id'] === fresh['id']),
        };
      },
      { timeout: 30_000 },
    )
    .toMatchObject({
      version: published,
      qualified: { allowed_targets: ['proposal', 'lost'], version: old['version'] },
      proposal: { allowed_targets: ['won', 'lost'], version: fresh['version'] },
    });
  const other = (await call(people.managerB, 'GET /deals/boards/b2b')).body;
  const seen = (other['columns'] as Column[]).flatMap((column) => column.deals);
  expect(seen).toEqual([]);
  expect((await call(sales, 'GET /deals/boards/unknown')).status).toBe(404);
}

it('scopes deal creation, reads and the board to the caller', async () => {
  const body = { title: 'خارج از دسترس', pipeline_key: 'b2b' };
  expect((await call(people.outsider, 'POST /deals', body)).status).toBe(403);
  const unknown = await call(sales, 'POST /deals', { ...body, pipeline_key: 'retail' });
  expect(unknown.body).toMatchObject({ code: 'UNKNOWN_PIPELINE' });
  const deal = await createDeal('تمدید قرارداد');
  const path = `GET /deals/${String(deal['id'])}`;
  expect((await call(people.agentA, path)).status).toBe(404);
  expect((await call(people.managerB, path)).status).toBe(404);
  expect((await call(people.outsider, path)).status).toBe(403);
  expect((await call(sales, path)).body).toMatchObject({ id: deal['id'], stage_id: 'new' });
  expect((await call(people.outsider, 'GET /deals/boards/b2b')).status).toBe(403);
});

it('T-329 links a deal to a lead its creator may view; any other lead id is unknown', async () => {
  const lead = await call(sales, 'POST /leads', { full_name: 'خریدار نوروز', source: 'api' });
  expect(lead.status).toBe(201);
  const body = { title: 'از لید', pipeline_key: 'b2b', lead_id: lead.body['id'] };
  const linked = await call(sales, 'POST /deals', body);
  expect(linked.status).toBe(201);
  expect(linked.body).toMatchObject({ lead_id: lead.body['id'] });
  const read = await call(sales, `GET /deals/${String(linked.body['id'])}`);
  expect(read.body).toMatchObject({ lead_id: lead.body['id'] });
  const other = await call(people.managerB, 'POST /leads', { full_name: 'تیم ب', source: 'api' });
  const hidden = await call(sales, 'POST /deals', { ...body, lead_id: other.body['id'] });
  expect(hidden).toMatchObject({ status: 422, body: { code: 'UNKNOWN_LEAD' } });
  const made = await call(sales, 'POST /deals', { ...body, lead_id: randomUUID() });
  expect(made).toMatchObject({ status: 422, body: { code: 'UNKNOWN_LEAD' } });
});

it('T-577 links only a contact and an account its creator can see; any other id is unknown', async () => {
  const contact = await call(sales, 'POST /contacts', { name: 'مریم کاظمی' });
  const account = await call(sales, 'POST /accounts', { name: 'آریا صنعت' });
  const links = { contact_id: contact.body['id'], account_id: account.body['id'] };
  const body = { title: 'با پیوند', pipeline_key: 'b2b' };
  const linked = await call(sales, 'POST /deals', { ...body, ...links });
  expect(linked).toMatchObject({ status: 201, body: links });
  const otherContact = await call(people.managerB, 'POST /contacts', { name: 'مخاطب تیم ب' });
  const otherAccount = await call(people.managerB, 'POST /accounts', { name: 'حساب تیم ب' });
  const refused = async (who: typeof sales, link: Json) =>
    (await call(who, 'POST /deals', { ...body, ...link })).body['code'];
  expect(await refused(sales, { contact_id: otherContact.body['id'] })).toBe('UNKNOWN_CONTACT');
  expect(await refused(sales, { account_id: otherAccount.body['id'] })).toBe('UNKNOWN_ACCOUNT');
  expect(await refused(sales, { contact_id: randomUUID() })).toBe('UNKNOWN_CONTACT');
  // A sales agent sees only its own contacts (scope A), even inside its team.
  expect(await refused(people.agentA, { contact_id: links.contact_id })).toBe('UNKNOWN_CONTACT');
  // A refused body writes nothing: no deal, so no creation audit row.
  const creations = async () =>
    (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM logs.audit_event WHERE tenant_id = $1 AND action = 'crm.deal.create'",
        [tenant],
      )
    ).rows[0]?.n;
  const before = await creations();
  expect(await refused(sales, { account_id: randomUUID() })).toBe('UNKNOWN_ACCOUNT');
  expect(await creations()).toBe(before);
});

it('T-592 names the owner on GET /deals/{id}, the board card and GET /leads/{id}', async () => {
  await pool.query("UPDATE orgs.user_profile SET display_name = 'مریم احمدی' WHERE id = $1", [
    sales.id,
  ]);
  const deal = await createDeal('نام مسئول');
  const read = await call(sales, `GET /deals/${String(deal['id'])}`);
  expect(read.body).toMatchObject({ owner_id: sales.id, owner_name: 'مریم احمدی' });
  expect(deal['owner_name']).toBeUndefined();
  type Column = { deals: Json[] };
  await expect
    .poll(
      async () => {
        const board = (await call(sales, 'GET /deals/boards/b2b')).body;
        const cards = (board['columns'] as Column[]).flatMap((column) => column.deals);
        return cards.find((card) => card['id'] === deal['id']);
      },
      { timeout: 30_000 },
    )
    .toMatchObject({ owner_id: sales.id, owner_name: 'مریم احمدی' });
  const lead = await call(sales, 'POST /leads', { company_name: 'نام مسئول', source: 'api' });
  const shown = await call(sales, `GET /leads/${String(lead.body['id'])}`);
  expect(shown.body).toMatchObject({ owner_id: sales.id, owner_name: 'مریم احمدی' });
});
