// @integration — T-605 GET /deals/{id}/timeline on real Corteza: the calls asked for from the deal
// page are timeline items with their status and time (the due time of a scheduled call), never the
// number. The reader's `cti.call.dial` scope applies to the requester: a sales agent sees their own
// call, their manager the team's calls, not another team's; an analyst, who may read the deal but
// not call, sees none. Calls of another deal or another record type stay out; paging keeps them.
// Once the recorded call has ended (T-608) the item says how it went for the customer, or that the
// agent's own phone did not answer, and how long they talked; a running call, an estimated end, a
// PBX that shows no customer leg and a call of another connection or tenant add nothing untrue.
import { randomUUID } from 'node:crypto';
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { AGENT, customer, dialedCalls, type Leg } from './test-support/dialed-calls.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, teamA, issuer } = api;
afterAll(() => api.stop(), 120_000);

const unit = await pool.query<{ business_unit_id: string }>(
  'SELECT business_unit_id FROM orgs.team WHERE id = $1',
  [teamA],
);
const businessUnitId = String(unit.rows[0]?.business_unit_id);
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
const teammate = await createPerson(pool, issuer, {
  tenantId: tenant,
  role: 'sales_agent',
  teams: [teamA],
  businessUnitId,
});
const analyst = await createPerson(pool, issuer, {
  tenantId: tenant,
  role: 'analyst',
  businessUnitId,
});

const pipeline: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ],
  transitions: { new: ['won'] },
};
const path = '/admin/settings/' + PIPELINES_KEY;
const proposed = await call(
  operator,
  `PUT ${path}`,
  { value: { pipelines: [pipeline] } },
  { 'if-match': '0' },
);
const published = Number(proposed.body['version']);
expect((await call(approver, `POST ${path}/approve`, { version: published })).status).toBe(200);

const created = await call(people.agentA, 'POST /deals', { title: 'تمدید', pipeline_key: 'b2b' });
expect(created.status).toBe(201);
const dealId = String(created.body['id']);

const { pbx, dial, record, forget: forgetCalls } = await dialedCalls(pool, tenant);

const own = await dial({
  by: people.agentA.id,
  related: ['deal', dealId],
  status: 'sent',
  requestedAt: '2026-01-01T09:00:00Z',
});
const scheduled = await dial({
  by: teammate.id,
  related: ['deal', dealId],
  status: 'requested',
  requestedAt: '2025-12-20T09:00:00Z',
  dueAt: '2026-01-02T10:00:00Z',
});
await dial({
  by: people.managerB.id,
  related: ['deal', dealId],
  status: 'failed',
  requestedAt: '2026-01-03T09:00:00Z',
});
await dial({
  by: people.agentA.id,
  related: ['deal', randomUUID()],
  status: 'sent',
  requestedAt: '2026-01-04T09:00:00Z',
});
await dial({
  by: people.agentA.id,
  related: ['contact', dealId],
  status: 'sent',
  requestedAt: '2026-01-05T09:00:00Z',
});

const callsOf = async (who: typeof people.agentA, query = '') => {
  const listed = await call(who, `GET /deals/${dealId}/timeline${query}`);
  expect(listed.status).toBe(200);
  return (listed.body['items'] as Json[]).filter((item) => item['type'] === 'call');
};

it('shows a manager the calls of their team, newest first, with status and time only', async () => {
  expect(await callsOf(people.managerA)).toEqual([
    { type: 'call', id: scheduled, at: '2026-01-02T10:00:00.000Z', state: 'requested' },
    { type: 'call', id: own, at: '2026-01-01T09:00:00.000Z', state: 'sent' },
  ]);
});

it('shows a sales agent their own call only; a reader who may not call sees none', async () => {
  expect((await callsOf(people.agentA)).map((item) => item['id'])).toEqual([own]);
  expect(await callsOf(analyst)).toEqual([]);
  expect((await call(people.managerB, `GET /deals/${dealId}/timeline`)).status).toBe(404);
});

it('pages through the calls with the other items without repeats', async () => {
  const seen: string[] = [];
  let query = '?limit=1';
  for (let page = 0; page < 10; page += 1) {
    const listed = await call(people.managerA, `GET /deals/${dealId}/timeline${query}`);
    seen.push(...(listed.body['items'] as Json[]).map((item) => String(item['id'])));
    const next = listed.body['next_cursor'];
    if (typeof next !== 'string') break;
    query = `?limit=1&cursor=${next}`;
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen.slice(-2)).toEqual([scheduled, own]);
});

const colleague: Leg = { extension: '102', disposition: 'answered', rang: 40, answered: 42 };

it.each([
  [
    'the customer talks',
    [AGENT, customer('answered', 3, 18)],
    { outcome: 'answered', duration_seconds: 42 },
  ],
  [
    'a transfer keeps the customer',
    [AGENT, customer('answered', 3, 18), colleague],
    { outcome: 'answered', duration_seconds: 42 },
  ],
  [
    'a second trunk answers',
    [AGENT, customer('failed'), customer('answered', 5, 30)],
    { outcome: 'answered', duration_seconds: 30 },
  ],
  ['every trunk fails', [AGENT, customer('failed'), customer('busy', 5)], { outcome: 'busy' }],
  ['the customer does not answer', [AGENT, customer('missed')], { outcome: 'missed' }],
  [
    "the agent's phone does not answer",
    [{ ...AGENT, disposition: 'missed', answered: undefined }],
    { outcome: 'agent_missed' },
  ],
  ['the PBX shows no customer leg', [AGENT], {}],
] as [string, Leg[], Json][])(
  'says how an ended call went: %s (T-608)',
  async (_name, legs, shown) => {
    await forgetCalls();
    await record(own, legs);
    expect(await callsOf(people.agentA)).toEqual([
      { type: 'call', id: own, at: '2026-01-01T09:00:00.000Z', state: 'sent', ...shown },
    ]);
  },
);

it('adds no outcome before the end, no talk time at an estimated end, nothing of others', async () => {
  const talk = [AGENT, customer('answered', 3, 18)];
  const shown = async () => (await callsOf(people.agentA))[0];
  const plain = { type: 'call', id: own, at: '2026-01-01T09:00:00.000Z', state: 'sent' };
  await forgetCalls();
  await record(own, talk, { running: true });
  expect(await shown()).toEqual(plain);
  await forgetCalls();
  await record(own, talk, { estimated: true });
  expect(await shown()).toEqual({ ...plain, outcome: 'answered' });
  await forgetCalls();
  await record(own, talk, { connectionId: await pbx('PBX 2') });
  expect(await shown()).toEqual(plain);
  await forgetCalls();
  await record(own, talk, { tenantId: randomUUID() });
  expect(await shown()).toEqual(plain);
});
