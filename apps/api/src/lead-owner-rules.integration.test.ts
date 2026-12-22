// @integration — T-587: the owner an assignment rule names, or the campaign owner a public lead
// form gives its leads, gets the record only when they may read it. On real Corteza and the
// migrated Lavin DB with the real permission matrix: the setting test refuses a rule owner whose
// lead grant is bound to another team; a rule owner disabled after approval is left out, so the
// next lead and deal wait in the rule's team; a form lead whose campaign owner is disabled has no
// owner but keeps the team. T-595: a lead entered by a role that cannot read leads (`cti_operator`)
// has no owner and waits in the creator's team; a sales agent still owns the lead they enter.
import { randomUUID } from 'node:crypto';
import { activeVersion, ASSIGNMENT_RULES_KEY, PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { submitFormLead } from './modules/crm/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
let options = {} as Parameters<typeof submitFormLead>[0];
const api = await startCrmApi((deps) => {
  options = deps;
  return [];
});
const { call, people, pool, tenant, teamA, teamB, issuer } = api;
afterAll(() => api.stop(), 120_000);

const manager = people.managerA;
const { rows } = await pool.query<{ unit: string }>(
  'SELECT business_unit_id AS unit FROM orgs.team WHERE id = $1',
  [teamA],
);
const businessUnitId = rows[0]?.unit ?? '';
const person = (role: string, scope?: { type: 'team' | 'business_unit'; id: string }) =>
  createPerson(pool, issuer, {
    tenantId: tenant,
    role,
    teams: [teamA],
    businessUnitId,
    ...(scope ? { scope } : {}),
  });
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
// In team A, but their lead grant is bound to team B only.
const viewerOfB = await person('viewer', { type: 'team', id: teamB });
const ruleOwner = await person('sales_agent');
const marketer = await person('marketing_manager', { type: 'business_unit', id: businessUnitId });
const leftMarketer = await person('marketing_manager', {
  type: 'business_unit',
  id: businessUnitId,
});
const callCenter = await person('cti_operator');
const seller = await person('sales_agent');
const disable = (who: TestPerson) =>
  pool.query("UPDATE orgs.user_profile SET status = 'disabled' WHERE id = $1", [who.id]);

/** Proposes a critical tenant setting and has a second admin approve it. */
async function publish(key: string, value: Json) {
  const path = '/admin/settings/' + key;
  const active = await activeVersion(pool, { tenant, key, environment: 'prod' });
  const expected = String(active?.version ?? 0);
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': expected });
  if (proposed.status !== 202) return proposed;
  return call(approver, `POST ${path}/approve`, { version: Number(proposed.body['version']) });
}

const account = String(
  (await call(manager, 'POST /accounts', { name: 'شمال داده', country: 'IR' })).body['id'],
);
const group = await call(manager, 'POST /customer-groups', {
  key: 'north',
  name: 'شمال',
  kind: 'manual',
});
await call(manager, `PUT /customer-groups/${String(group.body['id'])}/members/${account}`, {
  manual: 'include',
});
const stages = [
  { id: 'new', name: 'جدید', probability: 10 },
  { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
];
const pipeline = { key: 'b2b', name: { fa: 'سازمانی' }, stages, transitions: { new: ['won'] } };
expect((await publish(PIPELINES_KEY, { pipelines: [pipeline] })).status).toBe(200);

const rule = (owner: TestPerson) => ({
  rules: [{ group: 'north', team_id: teamA, owner_user_id: owner.id }],
});
const newLead = () =>
  call(manager, 'POST /leads', { full_name: 'سرنخ', source: 'manual', account_id: account });
const newDeal = () =>
  call(manager, 'POST /deals', { title: 'فروش', pipeline_key: 'b2b', account_id: account });

/** A lead from a public form of a campaign owned by `owner`, as the managers of team A see it. */
async function formLead(owner: TestPerson) {
  const form = { id: randomUUID(), campaignId: randomUUID(), consentText: 'رضایت دارم' };
  const result = await submitFormLead(options, {
    tenantId: tenant,
    correlationId: randomUUID(),
    form,
    owner: { businessUnitId, teamId: teamA, ownerUserId: owner.id },
    values: { full_name: 'فرم' },
    consent: true,
    utm: {},
    key: undefined,
  });
  expect(result.kind).toBe('created');
  const created = await pool.query<{ entity_id: string }>(
    "SELECT entity_id FROM logs.audit_event WHERE actor_id = $1 AND action = 'crm.lead.create'",
    [`lead_form:${form.id}`],
  );
  return (await call(manager, `GET /leads/${String(created.rows[0]?.entity_id)}`)).body;
}

describe('T-587 owners set by assignment rules and lead forms', () => {
  it('refuses a rule whose owner could not read the leads of its team', async () => {
    const refused = await publish(ASSIGNMENT_RULES_KEY, rule(viewerOfB));
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'SETTING_TEST_FAILED' });
    expect(JSON.stringify(refused.body)).toContain('owner_cannot_read');
  });

  it('gives a rule owner the lead and the deal, and leaves them out once disabled', async () => {
    expect((await publish(ASSIGNMENT_RULES_KEY, rule(ruleOwner))).status).toBe(200);
    const owned = { team_id: teamA, owner_id: ruleOwner.id };
    expect((await newLead()).body).toMatchObject(owned);
    expect((await newDeal()).body).toMatchObject(owned);
    await disable(ruleOwner);
    const queued = { team_id: teamA, owner_id: null };
    const lead = await newLead();
    expect([lead.status, lead.body]).toMatchObject([201, queued]);
    const deal = await newDeal();
    expect([deal.status, deal.body]).toMatchObject([201, queued]);
  });

  it('a form lead keeps a campaign owner who may read it, and drops one who left', async () => {
    expect(await formLead(marketer)).toMatchObject({ team_id: teamA, owner_id: marketer.id });
    await disable(leftMarketer);
    expect(await formLead(leftMarketer)).toMatchObject({ team_id: teamA, owner_id: null });
  });
});

describe('T-595 the creator owns a lead only when they may read it', () => {
  it('a call-center operator leaves the lead in the team, a sales agent owns theirs', async () => {
    const entered = await call(callCenter, 'POST /leads', { full_name: 'تماس', source: 'phone' });
    expect([entered.status, entered.body]).toMatchObject([201, { team_id: teamA, owner_id: null }]);
    const seen = await call(manager, `GET /leads/${String(entered.body['id'])}`);
    expect([seen.status, seen.body]).toMatchObject([200, { team_id: teamA, owner_id: null }]);
    const own = await call(seller, 'POST /leads', { full_name: 'فروش', source: 'manual' });
    expect([own.status, own.body]).toMatchObject([201, { team_id: teamA, owner_id: seller.id }]);
    const mine = await call(seller, `GET /leads/${String(own.body['id'])}`);
    expect(mine.status).toBe(200);
  });
});
