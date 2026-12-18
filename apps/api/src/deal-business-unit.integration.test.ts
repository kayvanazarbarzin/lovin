// @integration — T-564: deal lists on the `sale` projection honour business-unit grants. An analyst
// (`crm.deal.view` at business-unit scope) sees the deals of every team of their unit on the board,
// in the funnel and in a contact timeline, never a deal of a team in another unit; a sales agent
// (assigned scope) sees their own deal, and not another, in the timeline of their contact.
import { randomUUID } from 'node:crypto';
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, teamA, teamB, issuer } = api;
const { managerA, managerB, agentA, outsider } = people;
afterAll(() => api.stop(), 120_000);

const pipeline: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ],
  transitions: { new: ['won', 'lost'] },
};

async function publish() {
  const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
  const path = '/admin/settings/' + PIPELINES_KEY;
  const proposed = await call(
    operator,
    `PUT ${path}`,
    { value: { pipelines: [pipeline] } },
    {
      'if-match': '0',
    },
  );
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
  return version;
}

/** A second business unit with its own team (team C). */
async function otherUnitTeam() {
  const [unit, team] = [randomUUID(), randomUUID()];
  await pool.query(
    "INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'خدمات')",
    [tenant, unit],
  );
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'تیم ج')",
    [tenant, team, unit],
  );
  return team;
}

/**
 * An analyst of the sales unit. Corteza contacts carry no business unit yet, so the analyst also
 * views team A as a `viewer` to open team A's contact; team B's deal is then visible only through
 * the business-unit grant.
 */
async function analyst() {
  const { rows } = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE id = $1',
    [teamA],
  );
  const person = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'analyst',
    teams: [teamA],
    businessUnitId: rows[0]?.business_unit_id ?? '',
  });
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = 'viewer'`,
    [tenant, person.id],
  );
  return person;
}

async function insertDeal(row: { id: string; team: string; owner: string; fields: object }) {
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at)
     VALUES ($1, 'deal', $2, 1, $3, $4, $5, now())`,
    [tenant, row.id, row.team, row.owner, JSON.stringify(row.fields)],
  );
}

async function createContact(who: TestPerson, name: string) {
  const created = await call(who, 'POST /contacts', { name });
  expect(created.status).toBe(201);
  return created.body;
}

const version = await publish();
const teamC = await otherUnitTeam();
const reader = await analyst();
const contact = await createContact(managerA, 'مخاطب واحد فروش');
const agentContact = await createContact(agentA, 'مخاطب فروشنده');
const board = { pipeline_key: 'b2b', pipeline_version: version, amount: 1000 };
const deals = [
  { id: '7001', team: teamA, owner: managerA.id, title: 'معامله تیم الف', stage: 'new' },
  { id: '7002', team: teamB, owner: managerB.id, title: 'معامله تیم ب', stage: 'won' },
  { id: '7003', team: teamC, owner: managerB.id, title: 'معامله واحد دیگر', stage: 'new' },
];
for (const { id, team, owner, title, stage } of deals) {
  const fields = { ...board, title, stage, contact_id: contact['crm_ref'] };
  await insertDeal({ id, team, owner, fields });
}
for (const [id, owner, title] of [
  ['7004', agentA.id, 'معامله خود فروشنده'],
  ['7005', managerA.id, 'معامله مدیر'],
] as const) {
  await insertDeal({
    id,
    team: teamA,
    owner,
    fields: { title, contact_id: agentContact['crm_ref'] },
  });
}

const titlesOnBoard = (body: Json) =>
  (body['columns'] as { deals: Json[] }[]).flatMap((column) => column.deals.map((d) => d['title']));
const dealsInStage = (body: Json, id: string) =>
  (body['stages'] as Json[]).find((stage) => stage['id'] === id)?.['deals'];
const timelineTitles = async (who: TestPerson, of: Json) => {
  const response = await call(
    who,
    `GET /contacts/${String(of['id'])}/timeline?types=deal&limit=20`,
  );
  expect(response.status).toBe(200);
  return (response.body['items'] as Json[]).map((item) => item['summary']);
};

it('T-564 shows an analyst the deals of every team of their unit on the board and in the funnel', async () => {
  const shown = await call(reader, 'GET /deals/boards/b2b');
  expect(shown.status).toBe(200);
  expect(titlesOnBoard(shown.body).sort()).toEqual(['معامله تیم الف', 'معامله تیم ب'].sort());
  const funnel = await call(reader, 'GET /reports/sales/funnel?pipeline_key=b2b');
  expect(funnel.status).toBe(200);
  expect(dealsInStage(funnel.body, 'new')).toBe(1);
  expect(dealsInStage(funnel.body, 'won')).toBe(1);
  expect((await call(outsider, 'GET /deals/boards/b2b')).status).toBe(403);
  expect((await call(outsider, 'GET /reports/sales/funnel?pipeline_key=b2b')).status).toBe(403);
});

it('T-564 lists a contact’s deals by unit for an analyst and by assignment for a sales agent', async () => {
  const seen = await timelineTitles(reader, contact);
  expect(seen.sort()).toEqual(['معامله تیم الف', 'معامله تیم ب'].sort());
  expect(seen).not.toContain('معامله واحد دیگر');
  expect(await timelineTitles(agentA, agentContact)).toEqual(['معامله خود فروشنده']);
});
