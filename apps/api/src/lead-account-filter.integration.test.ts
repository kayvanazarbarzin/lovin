// @integration — T-596: `GET /leads?account_id=` lists one account's leads inside the caller's
// `crm.lead.view` scope, on real Corteza and the migrated Lavin DB with the real permission
// matrix. Another team's account gives a manager nothing; a sales agent sees only their own leads
// of an account; a bad id is 400; a caller whose field policy hides a lead's `account_id` is refused
// the filter (403, audited) so it cannot reveal the hidden link, while the plain list still works.
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant } = api;
afterAll(() => api.stop(), 120_000);

const { managerA, managerB, agentA, outsider } = people;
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
const listed = async (who: TestPerson, accountId: string) => {
  const response = await call(who, `GET /leads?account_id=${accountId}`);
  expect(response.status).toBe(200);
  return (response.body['items'] as { id: string }[]).map((item) => item.id).sort();
};

const north = await created(managerA, '/accounts', { name: 'شمال داده', country: 'IR' });
const south = await created(managerA, '/accounts', { name: 'جنوب داده', country: 'IR' });
const west = await created(managerB, '/accounts', { name: 'غرب داده', country: 'IR' });
const northLead = await lead(managerA, 'سرنخ شمال', north);
await lead(managerA, 'سرنخ بی‌حساب');
const southLead = await lead(managerA, 'سرنخ جنوب', south);
const westLead = await lead(managerB, 'سرنخ غرب', west);

describe('T-596 the lead list filtered by account', () => {
  it("lists only that account's leads, inside the caller's scope", async () => {
    expect(await listed(managerA, north)).toEqual([northLead]);
    expect(await listed(managerA, south)).toEqual([southLead]);
    expect(await listed(managerB, west)).toEqual([westLead]);
    // Team B's account and lead stay out of team A's list.
    expect(await listed(managerA, west)).toEqual([]);
    // A sales agent sees only the leads they own or are given.
    expect(await listed(agentA, north)).toEqual([]);
  });

  it('refuses a bad id and a caller without lead access', async () => {
    expect((await call(managerA, 'GET /leads?account_id=north')).status).toBe(400);
    expect((await call(outsider, `GET /leads?account_id=${north}`)).status).toBe(403);
  });

  it("refuses the filter to a caller whose field policy hides a lead's account", async () => {
    await pool.query(
      "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, 'crm.contact', 'account_id', 'crm.contact.export', 'hide')",
      [tenant],
    );
    expect((await call(agentA, `GET /leads?account_id=${north}`)).status).toBe(403);
    expect((await call(agentA, 'GET /leads')).status).toBe(200);
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM logs.audit_event WHERE actor_id = $1 AND action = 'crm.lead.view' AND outcome = 'denied'",
      [agentA.id],
    );
    expect(rows[0]?.n).toBe(1);
    // Sales managers hold `crm.contact.export`, so the policy leaves them the filter.
    expect(await listed(managerA, north)).toEqual([northLead]);
  });
});
