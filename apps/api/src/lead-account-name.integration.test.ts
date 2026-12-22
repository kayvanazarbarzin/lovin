// @integration — T-599: GET /leads gives each lead its account's name, read from the account
// projection inside the caller's `crm.account.view` scope, on real Corteza and the migrated Lavin DB
// with the real permission matrix. A sales agent gets the name of an account they may view and not
// of one they may not (no denial audited: nothing was asked for by id); a `crm.account` policy on
// `name` masks or hides it; a lead whose `account_id` the contact policy hides gets no name.
import { syncEntity } from '@lavin/crm-adapter';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { startCrmApi } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, projection, tenant } = api;
afterAll(() => api.stop(), 120_000);

const { managerA, agentA } = people;
const created = async (who: TestPerson, path: string, body: Record<string, unknown>) => {
  const response = await call(who, `POST ${path}`, body);
  expect(response.status).toBe(201);
  return String(response.body['id']);
};
const lead = (who: TestPerson, fullName: string, accountId?: string) =>
  created(who, '/leads', {
    full_name: fullName,
    source: 'manual',
    ...(accountId ? { account_id: accountId } : {}),
  });
/** Lead id → its listed `account_id` and `account_name` (absent when not given). */
const listed = async (who: TestPerson) => {
  const response = await call(who, 'GET /leads?limit=200');
  expect(response.status).toBe(200);
  const items = response.body['items'] as { id: string; account_id?: string | null }[];
  return new Map(items.map((item) => [item.id, item]));
};
const policy = (entity: string, field: string, mode: 'hide' | 'mask') =>
  pool.query(
    "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, $2, $3, 'crm.contact.export', $4)",
    [tenant, entity, field, mode],
  );

const north = await created(managerA, '/accounts', { name: 'شمال داده', country: 'IR' });
const own = await created(agentA, '/accounts', { name: 'حساب کارشناس الف', country: 'IR' });
const northLead = await lead(managerA, 'سرنخ شمال', north);
const plainLead = await lead(managerA, 'سرنخ بی‌حساب');
const ownLead = await lead(agentA, 'سرنخ کارشناس', own);
// The manager gives the agent a lead of an account the agent may not view.
const givenLead = await lead(managerA, 'سرنخ واگذارشده', north);
const version = (await call(managerA, `GET /leads/${givenLead}`)).body['version'];
const given = await call(
  managerA,
  `PATCH /leads/${givenLead}`,
  { owner_id: agentA.id },
  { 'if-match': `"${String(version)}"` },
);
expect(given.status).toBe(200);
await syncEntity(projection, 'account', true);

afterEach(async () => {
  await pool.query("DELETE FROM auth.field_policy WHERE tenant_id = $1 AND field <> 'phone'", [
    tenant,
  ]);
});

describe('T-599 account names on the lead list', () => {
  it("names each lead's account the caller may view", async () => {
    const manager = await listed(managerA);
    expect(manager.get(northLead)).toMatchObject({ account_id: north, account_name: 'شمال داده' });
    expect(manager.get(givenLead)).toMatchObject({ account_name: 'شمال داده' });
    expect(manager.get(ownLead)).toMatchObject({ account_name: 'حساب کارشناس الف' });
    expect(manager.get(plainLead)).not.toHaveProperty('account_name');

    const agent = await listed(agentA);
    expect(agent.get(ownLead)).toMatchObject({ account_id: own, account_name: 'حساب کارشناس الف' });
    // The agent sees the lead and its account id, but not the name of an account out of scope.
    expect(agent.get(givenLead)).toMatchObject({ account_id: north });
    expect(agent.get(givenLead)).not.toHaveProperty('account_name');
    expect(agent.has(northLead)).toBe(false);
    expect(await api.denied(agentA, 'crm.account.view')).toBe(0);
    expect(await api.denied(agentA, 'crm.lead.view')).toBe(0);
  });

  it('masks or hides the name under a crm.account policy on name', async () => {
    await policy('crm.account', 'name', 'mask');
    expect((await listed(agentA)).get(ownLead)).toMatchObject({
      account_name: '************ الف',
    });
    // Sales managers hold `crm.contact.export`: the policy leaves them the name.
    expect((await listed(managerA)).get(ownLead)).toMatchObject({
      account_name: 'حساب کارشناس الف',
    });
    await pool.query(
      "UPDATE auth.field_policy SET mode = 'hide' WHERE tenant_id = $1 AND entity = 'crm.account'",
      [tenant],
    );
    expect((await listed(agentA)).get(ownLead)).not.toHaveProperty('account_name');
  });

  it("gives no name when the contact policy hides the lead's account", async () => {
    await policy('crm.contact', 'account_id', 'hide');
    const agent = (await listed(agentA)).get(ownLead);
    expect(agent?.account_id ?? null).toBeNull();
    expect(agent).not.toHaveProperty('account_name');
    expect((await listed(managerA)).get(ownLead)).toMatchObject({
      account_name: 'حساب کارشناس الف',
    });
  });
});
