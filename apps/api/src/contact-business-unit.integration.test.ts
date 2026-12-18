// @integration — T-566: contacts and accounts carry their team's business unit. Records written
// without `bu_id` (as before T-566) are invisible to an analyst's business-unit grant until the
// worker's `assignUnits` run gives them their team's unit; a second run writes nothing; a contact
// created through the API carries the unit at once; a customer group's account list (projection)
// takes the unit from the account's team.
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { assignUnits, recordAggregateId, syncEntity } from '@lavin/crm-adapter';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, teamA, teamB, issuer, projection } = api;
afterAll(() => api.stop(), 120_000);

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

async function unitOf(team: string) {
  const { rows } = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE id = $1',
    [team],
  );
  return rows[0]?.business_unit_id ?? '';
}

const writer: Access = {
  tenantId: tenant,
  userId: null,
  teamIds: [],
  grants: { 'crm.contact.create': [[]], 'crm.account.create': [[]] },
  redactions: {},
};

/** A record as Lavin wrote contacts and accounts before T-566: team and owner, no unit. */
async function legacy(entity: 'contact' | 'account', title: string, teamId: string) {
  const owner = { teamId, ownerUserId: people.managerA.id };
  const record = await projection.crm.create(writer, entity, { title }, owner);
  if (!record) throw new Error(`${entity} not created`);
  expect(record.businessUnitId).toBeNull();
  return { ref: record.id, id: recordAggregateId(tenant, entity, record.id), title };
}

const teamC = await otherUnitTeam();
const analyst = await createPerson(pool, issuer, {
  tenantId: tenant,
  role: 'analyst',
  teams: [],
  businessUnitId: await unitOf(teamA),
});
const teams = [teamA, teamB, teamC];
type Legacy = Awaited<ReturnType<typeof legacy>>;
const contacts: Legacy[] = [];
const accounts: Legacy[] = [];
for (const [index, label] of ['الف', 'ب', 'ج'].entries()) {
  contacts.push(await legacy('contact', `مخاطب ${label}`, teams[index] ?? ''));
  accounts.push(await legacy('account', `حساب ${label}`, teams[index] ?? ''));
}

const names = (body: Json) => (body['items'] as Json[]).map((item) => item['name']).sort();
const listed = async (path: string) => {
  const response = await call(analyst, `GET ${path}`);
  expect(response.status).toBe(200);
  return names(response.body);
};
const opens = async (path: string) => (await call(analyst, `GET ${path}`)).status;

it('T-566 gives contacts and accounts without a unit their team’s unit, once', async () => {
  expect(await listed('/contacts?limit=50')).toEqual([]);
  expect(await listed('/accounts?limit=50')).toEqual([]);
  expect(await opens(`/contacts/${contacts[0]?.id}`)).toBe(404);

  expect(await assignUnits(projection, 'contact')).toBe(3);
  expect(await assignUnits(projection, 'account')).toBe(3);
  expect(await listed('/contacts?limit=50')).toEqual(['مخاطب الف', 'مخاطب ب']);
  expect(await listed('/accounts?limit=50')).toEqual(['حساب الف', 'حساب ب']);
  expect(await opens(`/contacts/${contacts[1]?.id}`)).toBe(200);
  expect(await opens(`/accounts/${accounts[0]?.id}`)).toBe(200);
  expect(await opens(`/contacts/${contacts[2]?.id}`)).toBe(404);
  expect(await opens(`/accounts/${accounts[2]?.id}`)).toBe(404);

  expect(await assignUnits(projection, 'contact')).toBe(0);
  expect(await assignUnits(projection, 'account')).toBe(0);
});

it('T-566 stores the creator’s team unit on a contact and an account made through the API', async () => {
  const contact = await call(people.managerA, 'POST /contacts', { name: 'مخاطب تازه' });
  expect(contact.status).toBe(201);
  expect(await opens(`/contacts/${String(contact.body['id'])}`)).toBe(200);
  const account = await call(people.managerB, 'POST /accounts', { name: 'حساب تازه' });
  expect(account.status).toBe(201);
  expect(await opens(`/accounts/${String(account.body['id'])}`)).toBe(200);
});

it('T-566 lists a customer group’s accounts by the team’s unit for an analyst', async () => {
  await syncEntity(projection, 'account');
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO sale.customer_group (tenant_id, key, name, kind)
     VALUES ($1, 'unit_check', 'بررسی واحد', 'manual') RETURNING id`,
    [tenant],
  );
  for (const account of accounts)
    await pool.query(
      `INSERT INTO sale.customer_group_member (tenant_id, group_id, record_id, account_id, manual)
       VALUES ($1, $2, $3, $4, 'include')`,
      [tenant, rows[0]?.id, account.ref, account.id],
    );
  expect(await listed('/accounts?group=unit_check')).toEqual(['حساب الف', 'حساب ب']);
  expect((await call(people.outsider, 'GET /accounts?group=unit_check')).status).toBe(403);
});
