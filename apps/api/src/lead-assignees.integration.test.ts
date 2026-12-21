// @integration — T-584: a lead is handed only to someone who may read it. On real Corteza and the
// migrated Lavin DB with the real permission matrix: `GET /crm/assignees?lead_id=` keeps the people
// of the caller's assign teams who, as owner, would see that lead; PATCH /leads/{id} refuses any
// other `owner_id` with 422 and writes nothing.
import {
  createPerson,
  disableRyukOnWindows,
  type PersonSpec,
  type TestPerson,
} from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, denied, people, pool, tenant, teamA, teamB, issuer } = api;
afterAll(() => api.stop(), 120_000);

const { rows } = await pool.query<{ unit: string }>(
  'SELECT business_unit_id AS unit FROM orgs.team WHERE id = $1',
  [teamA],
);
const businessUnitId = rows[0]?.unit ?? '';
const person = (role: string, team: string, scope?: PersonSpec['scope']) =>
  createPerson(pool, issuer, {
    tenantId: tenant,
    role,
    teams: [team],
    businessUnitId,
    ...(scope ? { scope } : {}),
  });
// In team A, but their lead grant is bound to team B only.
const viewerOfB = await person('viewer', teamA, { type: 'team', id: teamB });
// Reads every lead of the unit, but sits outside team A, so manager A may not assign to them.
const analystB = await person('analyst', teamB);
const disabledAgent = await person('sales_agent', teamA);
await pool.query("UPDATE orgs.user_profile SET status = 'disabled' WHERE id = $1", [
  disabledAgent.id,
]);

const lead = (
  await call(people.managerA, 'POST /leads', { company_name: 'شرکت واگذاری', source: 'api' })
).body;
const path = `/leads/${String(lead['id'])}`;
const ids = (body: Json) => (body['items'] as Json[]).map((item) => item['id']);
const assign = (owner: TestPerson, version: unknown) =>
  call(people.managerA, `PATCH ${path}`, { owner_id: owner.id }, { 'if-match': `"${version}"` });

describe('T-584 lead assignees', () => {
  it('lists, for a lead, only the people of the assign teams who could read it', async () => {
    const forLead = await call(people.managerA, `GET /crm/assignees?lead_id=${lead['id']}`);
    expect(forLead.status).toBe(200);
    expect(new Set(ids(forLead.body))).toEqual(new Set([people.managerA.id, people.agentA.id]));
    const plain = await call(people.managerA, 'GET /crm/assignees');
    expect(new Set(ids(plain.body))).toEqual(
      new Set([people.managerA.id, people.agentA.id, people.outsider.id, viewerOfB.id]),
    );
  });

  it('refuses an owner who could not read the lead or is outside the assign teams', async () => {
    for (const owner of [viewerOfB, analystB, people.outsider, disabledAgent, people.managerB]) {
      const refused = await assign(owner, lead['version']);
      expect(refused.status).toBe(422);
      expect(refused.body['code']).toBe('UNKNOWN_ASSIGNEE');
    }
    const unchanged = await call(people.managerA, `GET ${path}`);
    expect(unchanged.body).toMatchObject({
      owner_id: people.managerA.id,
      version: lead['version'],
    });
  });

  it('hands the lead to an agent of the team, who then reads it', async () => {
    const handed = await assign(people.agentA, lead['version']);
    expect(handed.status).toBe(200);
    expect(handed.body['owner_id']).toBe(people.agentA.id);
    expect((await call(people.agentA, `GET ${path}`)).status).toBe(200);
  });

  it('404 for a lead out of view, 400 for a bad id, 403 without crm.lead.assign', async () => {
    const before = await denied(people.managerB, 'crm.lead.view');
    const hidden = await call(people.managerB, `GET /crm/assignees?lead_id=${lead['id']}`);
    expect(hidden.status).toBe(404);
    expect(await denied(people.managerB, 'crm.lead.view')).toBe(before + 1);
    expect((await call(people.managerA, 'GET /crm/assignees?lead_id=x')).status).toBe(400);
    expect((await call(people.agentA, 'GET /crm/assignees')).status).toBe(403);
  });
});
