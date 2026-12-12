// @integration — T-503 (SALE-010) on real Corteza, behind `feature.sales.forecast`: quotas are
// managed inside the responsible team's scope (one allow, one deny, one cross-team case); a quota
// overlapping a live quota of the same owner is refused; a deal of a Tehran account is in the
// Tehran territory and moves to the Isfahan one when the account's province changes; every change
// is audited and published.
import { syncEntity } from '@lavin/crm-adapter';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { customerGroupConsumer } from './index.ts';
import { quotaRoutes } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi(({ pool, audit }) => [quotaRoutes({ pool, audit })]);
const { call, denied, issuer, people, pool, projection, tenant, teamA, teamB } = api;
const consumer = customerGroupConsumer(tenant);
afterAll(() => api.stop(), 120_000);

const MEHR = { kind: 'month', year: 1405, number: 7 };
const ABAN = { kind: 'month', year: 1405, number: 8 };
const teamQuota = (team: string, period: Json) => ({
  owner_type: 'team',
  owner_id: team,
  period,
  target_amount: 5_000_000_000,
});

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

async function provinceGroup(key: string, province: string) {
  const rule = { any: [{ all: [{ attribute: 'province', op: 'in', values: [province] }] }] };
  const made = await call(people.managerA, 'POST /customer-groups', {
    key,
    name: key,
    kind: 'rule',
    rule,
  });
  expect(made.status).toBe(201);
  return made.body['id'] as string;
}

async function publishPipeline() {
  const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
  const path = '/admin/settings/' + PIPELINES_KEY;
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ];
  const pipeline = { key: 'b2b', name: { fa: 'سازمانی' }, stages, transitions: { new: ['won'] } };
  const value = { pipelines: [pipeline] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

/** PATCH headers: these routes take plain JSON (the CRM helper defaults to merge-patch). */
const patch = (version: string) => ({ 'if-match': version, 'content-type': 'application/json' });
const ids = (body: Json) => (body['items'] as { id: string }[]).map((item) => item.id);

describe('T-503 sales quotas and territories', () => {
  let mehrA = '';

  it('stays off until the tenant turns the flag on', async () => {
    const off = await call(people.managerA, 'GET /sales/quotas');
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    const admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
    const flag = 'PUT /admin/settings/feature.sales.forecast';
    expect((await call(admin, flag, { value: true }, { 'if-match': '"0"' })).status).toBe(200);
    expect((await call(people.managerA, 'GET /sales/quotas')).status).toBe(200);
  });

  it('manages quotas inside the responsible team scope: allow, deny and cross-team', async () => {
    const made = await call(people.managerA, 'POST /sales/quotas', teamQuota(teamA, MEHR));
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      owner_name: 'تیم الف',
      team_id: teamA,
      starts_at: '2026-09-22T20:30:00.000Z',
      ends_at: '2026-10-22T20:30:00.000Z',
      target_amount: 5_000_000_000,
      currency: 'IRR',
      version: 1,
    });
    mehrA = made.body['id'] as string;
    const raised = await call(
      people.managerA,
      `PATCH /sales/quotas/${mehrA}`,
      { target_amount: 6_000_000_000 },
      patch('"1"'),
    );
    expect([raised.status, raised.body['version']]).toEqual([200, 2]);
    const stale = patch('"1"');
    const late = await call(
      people.managerA,
      `PATCH /sales/quotas/${mehrA}`,
      { currency: 'USD' },
      stale,
    );
    expect(late.status).toBe(412);

    const agent = await call(people.agentA, 'GET /sales/quotas');
    expect([agent.status, agent.body['code']]).toEqual([403, 'AUTHZ_DENIED']);
    expect(await denied(people.agentA, 'sales.quota.view')).toBe(1);

    expect(ids((await call(people.managerB, 'GET /sales/quotas')).body)).toEqual([]);
    const edit = patch('"2"');
    const foreign = await call(
      people.managerB,
      `PATCH /sales/quotas/${mehrA}`,
      { target_amount: 1 },
      edit,
    );
    expect(foreign.status).toBe(404);
    expect(await denied(people.managerB, 'sales.quota.manage')).toBe(1);
    const forA = await call(people.managerB, 'POST /sales/quotas', teamQuota(teamA, ABAN));
    expect([forA.status, forA.body['code']]).toEqual([403, 'AUTHZ_DENIED']);
  });

  it("takes a user's quota only for one of the user's teams", async () => {
    const choices = await call(people.managerA, 'GET /sales/quota-teams');
    expect(choices.body['items']).toEqual([
      {
        id: teamA,
        name: 'تیم الف',
        members: expect.arrayContaining([{ id: people.agentA.id, name: expect.any(String) }]),
      },
    ]);
    const quota = {
      owner_type: 'user',
      owner_id: people.agentA.id,
      period: MEHR,
      target_amount: 1,
    };
    const noTeam = await call(people.managerA, 'POST /sales/quotas', quota);
    expect([noTeam.status, noTeam.body['code']]).toEqual([422, 'QUOTA_TEAM']);
    const notMember = await call(people.managerB, 'POST /sales/quotas', {
      ...quota,
      team_id: teamB,
    });
    expect([notMember.status, notMember.body['code']]).toEqual([422, 'QUOTA_OWNER']);
    const made = await call(people.managerA, 'POST /sales/quotas', { ...quota, team_id: teamA });
    expect([made.status, made.body['team_id']]).toEqual([201, teamA]);
  });

  it('refuses a quota overlapping a live quota of the same owner in time', async () => {
    const quarter = { kind: 'quarter', year: 1405, number: 3 };
    const inside = await call(people.managerA, 'POST /sales/quotas', teamQuota(teamA, quarter));
    expect([inside.status, inside.body['code']]).toEqual([409, 'QUOTA_OVERLAP']);
    const again = await call(people.managerA, 'POST /sales/quotas', teamQuota(teamA, MEHR));
    expect(again.status).toBe(409);
    const otherOwner = await call(people.managerB, 'POST /sales/quotas', teamQuota(teamB, MEHR));
    expect(otherOwner.status).toBe(201);
    const aban = await call(people.managerA, 'POST /sales/quotas', teamQuota(teamA, ABAN));
    expect(aban.status).toBe(201);
    const move = (version: string) =>
      call(
        people.managerA,
        `PATCH /sales/quotas/${aban.body['id'] as string}`,
        { period: MEHR },
        patch(version),
      );
    expect((await move('"1"')).status).toBe(409);
    const gone = await call(people.managerA, `DELETE /sales/quotas/${mehrA}`, undefined, {
      'if-match': '"2"',
    });
    expect(gone.status).toBe(204);
    expect((await move('"1"')).body).toMatchObject({ period: MEHR, version: 2 });
  });

  it('places a Tehran deal in the Tehran territory and moves it with the province', async () => {
    await publishPipeline();
    const [tehran, isfahan] = [
      await provinceGroup('tehran', 'tehran'),
      await provinceGroup('isfahan', 'isfahan'),
    ];
    const territory = (name: string, group: string) =>
      call(people.managerA, 'POST /sales/territories', { name, group_ids: [group] });
    const north = await territory('قلمرو تهران', tehran);
    const center = await territory('قلمرو اصفهان', isfahan);
    expect([north.status, center.status]).toEqual([201, 201]);
    expect(north.body['groups']).toEqual([{ id: tehran, key: 'tehran', name: 'tehran' }]);
    expect((await territory('قلمرو تهران', isfahan)).status).toBe(409);
    expect((await territory('بی‌گروه', mehrA)).body['code']).toBe('UNKNOWN_GROUP');

    const account = await call(people.managerA, 'POST /accounts', {
      name: 'مشتری تهران',
      country: 'IR',
      province: 'tehran',
    });
    const accountId = account.body['id'] as string;
    const deal = await call(people.managerA, 'POST /deals', {
      title: 'فروش تهران',
      pipeline_key: 'b2b',
      account_id: accountId,
    });
    expect(deal.status).toBe(201);
    await consumerRun();
    await syncEntity(projection, 'deal', true);
    const deals = async (who: typeof people.managerA, id: unknown) =>
      ids((await call(who, `GET /sales/territories/${id as string}/deals`)).body);
    expect(await deals(people.managerA, north.body['id'])).toEqual([deal.body['id']]);
    expect(await deals(people.managerB, north.body['id'])).toEqual([]);

    const moved = await call(
      people.managerA,
      `PATCH /accounts/${accountId}`,
      { province: 'isfahan' },
      { 'if-match': `"${account.body['version'] as number}"` },
    );
    expect(moved.status).toBe(200);
    await consumerRun();
    expect(await deals(people.managerA, north.body['id'])).toEqual([]);
    expect(await deals(people.managerA, center.body['id'])).toEqual([deal.body['id']]);

    const renamed = await call(
      people.managerB,
      `PATCH /sales/territories/${north.body['id'] as string}`,
      { name: 'قلمرو پایتخت' },
      patch('"1"'),
    );
    expect([renamed.status, renamed.body['version']]).toEqual([200, 2]);
    const target = { owner_type: 'territory', owner_id: north.body['id'], team_id: teamA };
    const quota = await call(people.managerA, 'POST /sales/quotas', {
      ...target,
      period: MEHR,
      target_amount: 9,
    });
    expect([quota.status, quota.body['owner_name']]).toEqual([201, 'قلمرو پایتخت']);
    const inUse = await call(
      people.managerA,
      `DELETE /sales/territories/${north.body['id'] as string}`,
      undefined,
      {
        'if-match': '"2"',
      },
    );
    expect([inUse.status, inUse.body['code']]).toEqual([409, 'TERRITORY_IN_USE']);
  });

  it('audits and publishes every saved change once', async () => {
    const { rows: audited } = await pool.query<{ entity_id: string; action: string }>(
      `SELECT entity_id, action FROM logs.audit_event WHERE tenant_id = $1 AND outcome = 'success'
          AND entity_type IN ('sale_quota', 'sale_territory')
        ORDER BY entity_id COLLATE "C", action COLLATE "C"`,
      [tenant],
    );
    const { rows: published } = await pool.query<{ entity_id: string; action: string }>(
      `SELECT * FROM (SELECT aggregate_id::text AS entity_id,
              'sales.' || split_part(event_type, '.', 2) || '.' ||
              CASE payload->>'kind' WHEN 'created' THEN 'create' WHEN 'updated' THEN 'edit'
                   ELSE 'delete' END AS action
         FROM evnt.outbox WHERE tenant_id = $1 AND event_type LIKE 'sale.%.changed.v1') event
        ORDER BY entity_id COLLATE "C", action COLLATE "C"`,
      [tenant],
    );
    expect(audited.length).toBe(11);
    expect(published).toEqual(audited);
  });
});
