// @integration — T-537 customer groups on real Corteza: a rule group (industry = X AND province =
// Tehran) holds exactly the matching projected accounts; an account whose province changes leaves
// and rejoins within one consumer run; a manual include stays and a manual exclude keeps an account
// out across recomputes; the preview equals the membership; the account list filters by group;
// the sales funnel counts only deals of member accounts; view/manage permissions and the account
// scope (cross-team 404 + audit) hold.
import { syncEntity } from '@lavin/crm-adapter';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { customerGroupConsumer } from './index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, denied, issuer, people, pool, projection, tenant } = api;
const consumer = customerGroupConsumer(tenant);
afterAll(() => api.stop(), 120_000);

const RULE = {
  any: [
    {
      all: [
        { attribute: 'industry', op: 'in', values: ['فناوری'] },
        { attribute: 'province', op: 'in', values: ['tehran'] },
      ],
    },
  ],
};

/** One consumer run over every account and group event not yet handled. */
async function consumerRun() {
  await syncEntity(projection, 'account', true);
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT *, id AS event_id FROM evnt.outbox o WHERE tenant_id = $1
        AND event_type = ANY ($2::text[]) AND NOT EXISTS
        (SELECT 1 FROM evnt.inbox i WHERE i.consumer = $3 AND i.event_id = o.id)
      ORDER BY occurred_at`,
    [tenant, consumer.eventTypes, consumer.consumer],
  );
  for (const row of rows) {
    const occurred = new Date(row.occurred_at).toISOString();
    await handleOnce({ pool, ...consumer }, { ...row, occurred_at: occurred });
  }
}

async function account(who: typeof people.managerA, name: string, fields: Json) {
  const made = await call(who, 'POST /accounts', { name, country: 'IR', ...fields });
  expect(made.status).toBe(201);
  return made.body as { id: string; crm_ref: string; version: number };
}

async function members(groupId: string) {
  const { rows } = await pool.query<{ record_id: string }>(
    'SELECT record_id FROM sale.customer_group_member WHERE group_id = $1 AND member ORDER BY 1',
    [groupId],
  );
  return rows.map((row) => row.record_id);
}

const names = (body: Json) => (body['items'] as { name: string }[]).map((item) => item.name).sort();

const fit = await account(people.managerA, 'الف فناوری تهران', {
  industry: 'فناوری',
  province: 'tehran',
});
const otherIndustry = await account(people.managerA, 'الف ساخت تهران', {
  industry: 'ساخت',
  province: 'tehran',
});
const fitB = await account(people.managerB, 'ب فناوری تهران', {
  industry: 'فناوری',
  province: 'tehran',
});
const isfahan = await account(people.managerA, 'الف فناوری اصفهان', {
  industry: 'فناوری',
  province: 'isfahan',
});

describe('T-537 customer groups', () => {
  let ruleGroup = '';

  it('holds exactly the matching accounts, shown only inside the account scope', async () => {
    const made = await call(people.managerA, 'POST /customer-groups', {
      key: 'tehran_it',
      name: 'فناوری تهران',
      kind: 'rule',
      rule: RULE,
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ version: 1, membership_current: false });
    ruleGroup = made.body['id'] as string;
    await consumerRun();
    expect(await members(ruleGroup)).toEqual([fit.crm_ref, fitB.crm_ref].sort());
    const listA = await call(people.managerA, `GET /customer-groups/${ruleGroup}/members`);
    expect(names(listA.body)).toEqual(['الف فناوری تهران']);
    const listB = await call(people.managerB, `GET /customer-groups/${ruleGroup}/members`);
    expect(names(listB.body)).toEqual(['ب فناوری تهران']);
    const preview = await call(people.managerA, 'POST /customer-groups/preview', { rule: RULE });
    expect(preview.body).toMatchObject({ total: 1, items: [{ account_id: fit.id }] });
    const group = await call(people.managerA, `GET /customer-groups/${ruleGroup}`);
    expect(group.body).toMatchObject({ membership_current: true });
    const filtered = await call(people.managerA, 'GET /accounts?group=tehran_it');
    expect(names(filtered.body)).toEqual(['الف فناوری تهران']);
  });

  it('moves an account out and back in when its province changes, in one consumer run', async () => {
    const moved = await call(
      people.managerA,
      `PATCH /accounts/${isfahan.id}`,
      { province: 'tehran' },
      { 'if-match': `"${isfahan.version}"` },
    );
    expect(moved.status).toBe(200);
    await consumerRun();
    expect(await members(ruleGroup)).toContain(isfahan.crm_ref);
    const back = await call(
      people.managerA,
      `PATCH /accounts/${isfahan.id}`,
      { province: 'isfahan' },
      { 'if-match': `"${moved.body['version'] as number}"` },
    );
    expect(back.status).toBe(200);
    await consumerRun();
    expect(await members(ruleGroup)).not.toContain(isfahan.crm_ref);
    const events = await pool.query(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'crm.customer_group.membership_changed.v1'
        AND aggregate_id = $1 AND payload->>'account_id' = $2 ORDER BY occurred_at`,
      [ruleGroup, isfahan.id],
    );
    expect(events.rows.map((row) => (row.payload as Json)['member'])).toEqual([true, false]);
  });

  it('keeps manual includes and excludes across recomputes of a mixed group', async () => {
    const made = await call(people.managerA, 'POST /customer-groups', {
      key: 'tehran_mixed',
      name: 'ترکیبی',
      kind: 'mixed',
      rule: RULE,
    });
    const id = made.body['id'] as string;
    await consumerRun();
    const hand = (accountId: string, manual: string | null) =>
      call(people.managerA, `PUT /customer-groups/${id}/members/${accountId}`, { manual });
    expect((await hand(otherIndustry.id, 'include')).body).toMatchObject({ member: true });
    expect((await hand(fit.id, 'exclude')).body).toMatchObject({ member: false });
    const edited = await call(
      people.managerA,
      `PATCH /customer-groups/${id}`,
      { name: 'ترکیبی تهران', rule: RULE },
      { 'if-match': '"1"' },
    );
    expect(edited.body).toMatchObject({ version: 2, membership_current: false });
    await consumerRun();
    expect(await members(id)).toEqual([otherIndustry.crm_ref, fitB.crm_ref].sort());
    const excluded = await call(
      people.managerA,
      `GET /customer-groups/${id}/members?state=excluded`,
    );
    expect(excluded.body['items']).toEqual([
      { account_id: fit.id, name: 'الف فناوری تهران', source: 'exclude' },
    ]);
    expect((await hand(fit.id, null)).body).toMatchObject({ member: true });
    const ruleOnly = `PUT /customer-groups/${ruleGroup}/members/${fit.id}`;
    expect((await call(people.managerA, ruleOnly, { manual: 'exclude' })).status).toBe(422);
  });

  it('checks view/manage permissions and the account scope', async () => {
    expect((await call(people.outsider, 'GET /customer-groups')).status).toBe(403);
    const agentList = await call(people.agentA, 'GET /customer-groups');
    expect(agentList.status).toBe(200);
    expect(agentList.body['items']).toHaveLength(2);
    const agentMake = await call(people.agentA, 'POST /customer-groups', {
      key: 'nope',
      name: 'نه',
      kind: 'manual',
    });
    expect(agentMake.status).toBe(403);
    const crossTeam = await call(
      people.managerB,
      `PUT /customer-groups/${ruleGroup}/members/${fit.id}`,
      { manual: null },
    );
    expect(crossTeam.status).toBe(404);
    expect(await denied(people.managerB, 'crm.group.member')).toBe(1);
    expect((await call(people.outsider, 'GET /accounts?group=tehran_it')).status).toBe(403);
    const taken = await call(people.managerA, 'POST /customer-groups', {
      key: 'tehran_it',
      name: 'دوباره',
      kind: 'manual',
    });
    expect(taken.status).toBe(409);
  });

  it('counts only deals of member accounts in the sales funnel', async () => {
    const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
    const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
    const path = '/admin/settings/' + PIPELINES_KEY;
    const stages = [
      { id: 'new', name: 'جدید', probability: 10 },
      { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    ];
    const value = {
      pipelines: [{ key: 'b2b', name: { fa: 'سازمانی' }, stages, transitions: { new: ['won'] } }],
    };
    const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
    const version = Number(proposed.body['version']);
    expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
    for (const linked of [fit, isfahan])
      expect(
        (
          await call(people.managerA, 'POST /deals', {
            title: 'فروش',
            pipeline_key: 'b2b',
            account_id: linked.id,
          })
        ).status,
      ).toBe(201);
    await syncEntity(projection, 'deal', true);
    const funnel = (query: string) =>
      call(people.managerA, `GET /reports/sales/funnel?pipeline_key=b2b${query}`);
    expect((await funnel('')).body['open']).toMatchObject({ deals: 2 });
    expect((await funnel('&group=tehran_mixed')).body['open']).toMatchObject({ deals: 1 });
    expect((await funnel('&group=missing')).body['open']).toMatchObject({ deals: 0 });
    const agentView = await call(
      people.agentA,
      'GET /reports/sales/funnel?pipeline_key=b2b&group=tehran_mixed',
    );
    expect(agentView.status).toBe(200);
  });

  it('deletes a group with If-Match and frees its key', async () => {
    const stale = await call(people.managerA, `DELETE /customer-groups/${ruleGroup}`, undefined, {
      'if-match': '"9"',
    });
    expect(stale.status).toBe(412);
    const gone = await call(people.managerA, `DELETE /customer-groups/${ruleGroup}`, undefined, {
      'if-match': '"1"',
    });
    expect(gone.status).toBe(204);
    expect(await members(ruleGroup)).toEqual([]);
    expect((await call(people.managerA, `GET /customer-groups/${ruleGroup}`)).status).toBe(404);
    const again = await call(people.managerA, 'POST /customer-groups', {
      key: 'tehran_it',
      name: 'دوباره',
      kind: 'manual',
    });
    expect(again.status).toBe(201);
  });
});
