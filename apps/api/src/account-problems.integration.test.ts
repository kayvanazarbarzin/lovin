// @integration — T-583: GET /accounts/problems on real Corteza and the account projection. Accounts
// written past the rules (straight into Corteza, as before T-536 or through the pre-T-581 422 bug)
// are listed with each problem, by name; valid and foreign addresses are not; paging has no
// repeats; another team's manager sees only their own; a field the policy hides drops its problem;
// a role without `crm.account.view` gets 403.
import { loadAccess } from '@lavin/authz';
import { syncEntity } from '@lavin/crm-adapter';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, projection, teamA, teamB, tenant } = api;
afterAll(() => api.stop(), 120_000);

async function seed(owner: TestPerson, team: string, fields: Record<string, string>) {
  const access = await loadAccess(pool, {
    kind: 'user',
    subject: owner.subject,
    tenantId: tenant,
    groups: [],
  });
  await projection.crm.create(access, 'account', fields, { teamId: team, ownerUserId: owner.id });
}

async function problems(who: TestPerson, query = '') {
  const response = await call(who, `GET /accounts/problems${query}`);
  return {
    status: response.status,
    next: response.body['next_cursor'] as string | null,
    items: ((response.body['items'] as Json[] | undefined) ?? []).map((item) => [
      item['name'],
      item['problems'],
    ]),
  };
}

beforeAll(async () => {
  const manager = people.managerA;
  await seed(manager, teamA, { title: 'الف استان', country: 'IR', province: 'تهران' });
  await seed(manager, teamA, {
    title: 'ب کد پستی',
    country: 'IR',
    postal_code: '123',
    customer_type: 'retired_type',
  });
  await seed(manager, teamA, { title: 'پ رده', tier: 'gold', province: 'tehran' });
  await seed(manager, teamA, { title: 'ت آلمان', country: 'DE', province: 'Bayern' });
  await seed(manager, teamA, {
    title: 'ث درست',
    country: 'IR',
    province: 'fars',
    postal_code: '۷۱۳۴۵-۶۷۸۹۰',
    customer_type: 'company',
    tier: 'key',
  });
  await seed(people.managerB, teamB, { title: 'ج تیم ب', province: 'Shiraz' });
  await seed(people.agentA, teamA, { title: 'چ کارشناس', province: 'Isfahan' });
  await syncEntity(projection, 'account', true);
}, 120_000);

describe('T-583 accounts with problems', () => {
  it('lists each account whose stored values break the rules, by name, with its problems', async () => {
    const listed = await problems(people.managerA);
    expect(listed.status).toBe(200);
    expect(listed.items).toEqual([
      ['الف استان', ['INVALID_PROVINCE']],
      ['ب کد پستی', ['UNKNOWN_CUSTOMER_TYPE', 'INVALID_POSTAL_CODE']],
      ['پ رده', ['UNKNOWN_TIER']],
      ['چ کارشناس', ['INVALID_PROVINCE']],
    ]);
    expect(listed.next).toBeNull();
  });

  it('pages without repeats and refuses a bad cursor', async () => {
    const first = await problems(people.managerA, '?limit=3');
    expect(first.items).toHaveLength(3);
    const second = await problems(people.managerA, `?limit=3&cursor=${String(first.next)}`);
    expect(second.items.map((item) => item[0])).toEqual(['چ کارشناس']);
    expect(second.next).toBeNull();
    const bad = await call(people.managerA, 'GET /accounts/problems?cursor=nonsense');
    expect([bad.status, bad.body['code']]).toEqual([400, 'INVALID_CURSOR']);
  });

  it('keeps to the scope and the field policy; a role without account view is refused', async () => {
    expect((await problems(people.managerB)).items).toEqual([['ج تیم ب', ['INVALID_PROVINCE']]]);
    expect((await problems(people.agentA)).items).toEqual([['چ کارشناس', ['INVALID_PROVINCE']]]);
    await pool.query(
      "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, 'crm.account', 'province', 'crm.account.export', 'hide')",
      [tenant],
    );
    expect((await problems(people.agentA)).items).toEqual([]);
    expect((await problems(people.managerA)).items).toHaveLength(4);
    expect((await call(people.outsider, 'GET /accounts/problems')).status).toBe(403);
  });
});
