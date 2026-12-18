// @integration — SALE-009 (T-111): funnel and win/loss over the `sale.deal` view equal the
// hand-computed fixture, and each caller sees only the figures of the deals in their scope.
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { startCrmApi } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant, teamA, teamB, issuer } = api;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
afterAll(() => api.stop(), 120_000);

const pipeline: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'qualified', name: 'واجد شرایط', probability: 30 },
    { id: 'proposal', name: 'پیشنهاد', probability: 60 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ],
  transitions: { new: ['qualified', 'lost'], qualified: ['proposal'], proposal: ['won', 'lost'] },
};

async function publish() {
  const path = '/admin/settings/' + PIPELINES_KEY;
  const value = { pipelines: [pipeline] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
  return version;
}

const version = await publish();
const { managerA, agentA, managerB, outsider } = people;

type Deal = [team: string, owner: TestPerson, stage: string, amount: number, reason?: string];
const deals: Deal[] = [
  [teamA, agentA, 'new', 1000],
  [teamA, managerA, 'new', 3000],
  [teamA, agentA, 'proposal', 2000],
  [teamA, managerA, 'won', 5000],
  [teamA, agentA, 'won', 1500],
  [teamA, managerA, 'lost', 4000, 'قیمت'],
  [teamA, agentA, 'lost', 1000, 'قیمت'],
  [teamA, managerA, 'lost', 500, 'زمان‌بندی'],
  [teamB, managerB, 'new', 7000],
  [teamB, managerB, 'won', 9000],
  [teamB, managerB, 'lost', 2500, 'رقیب'],
];

async function insert(
  row: { id: string; team: string; owner: string; fields: object },
  deleted = false,
) {
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at, deleted)
     VALUES ($1, 'deal', $2, 1, $3, $4, $5, now(), $6)`,
    [tenant, row.id, row.team, row.owner, JSON.stringify(row.fields), deleted],
  );
}

for (const [index, [team, owner, stage, amount, reason]] of deals.entries()) {
  const fields = { pipeline_key: 'b2b', pipeline_version: version, stage, amount };
  await insert({
    id: `9${index}`,
    team,
    owner: owner.id,
    fields: { ...fields, lost_reason: reason },
  });
}
// Neither counts: a deleted deal and a deal of another pipeline, both in team A.
const won = { pipeline_key: 'b2b', pipeline_version: version, stage: 'won', amount: 100_000 };
await insert({ id: '80', team: teamA, owner: managerA.id, fields: won }, true);
const retail = { ...won, pipeline_key: 'retail', stage: 'new' };
await insert({ id: '81', team: teamA, owner: managerA.id, fields: retail });

const stage = (id: string, deals: number, amount: number, weighted: number) => ({
  id,
  deals,
  amount,
  weighted_amount: weighted,
});
const funnel = (who: TestPerson) => call(who, 'GET /reports/sales/funnel?pipeline_key=b2b');
const winLoss = (who: TestPerson) => call(who, 'GET /reports/sales/win-loss?pipeline_key=b2b');
const boardAmounts = async (who: TestPerson) => {
  const board = await call(who, 'GET /deals/boards/b2b');
  expect(board.status).toBe(200);
  const columns = board.body['columns'] as { deals: { amount: number | null }[] }[];
  const amounts = columns.flatMap((column) => column.deals.map((deal) => deal.amount));
  return amounts.sort((a, b) => (a ?? 0) - (b ?? 0));
};

it('SALE-009 funnel equals the hand-computed figures of the team manager', async () => {
  const report = await funnel(managerA);
  expect(report.status).toBe(200);
  expect(report.body).toMatchObject({
    pipeline_key: 'b2b',
    version,
    stages: [
      stage('new', 2, 4000, 400),
      stage('qualified', 0, 0, 0),
      stage('proposal', 1, 2000, 1200),
      stage('won', 2, 6500, 6500),
      stage('lost', 3, 5500, 0),
    ],
    open: { deals: 3, amount: 6000, weighted_amount: 1600 },
  });
});

it('SALE-009 win/loss equals the hand-computed figures of the team manager', async () => {
  expect((await winLoss(managerA)).body).toEqual({
    pipeline_key: 'b2b',
    version,
    won: { deals: 2, amount: 6500 },
    lost: { deals: 3, amount: 5500 },
    win_rate: 0.4,
    lost_reasons: [
      { reason: 'قیمت', deals: 2, amount: 5000 },
      { reason: 'زمان‌بندی', deals: 1, amount: 500 },
    ],
  });
});

it('SALE-009 gives each caller only the figures of their scope', async () => {
  expect((await funnel(agentA)).body).toMatchObject({
    stages: [
      stage('new', 1, 1000, 100),
      stage('qualified', 0, 0, 0),
      stage('proposal', 1, 2000, 1200),
      stage('won', 1, 1500, 1500),
      stage('lost', 1, 1000, 0),
    ],
    open: { deals: 2, amount: 3000, weighted_amount: 1300 },
  });
  expect((await winLoss(managerB)).body).toMatchObject({
    won: { deals: 1, amount: 9000 },
    lost: { deals: 1, amount: 2500 },
    win_rate: 0.5,
    lost_reasons: [{ reason: 'رقیب', deals: 1, amount: 2500 }],
  });
  expect((await funnel(outsider)).status).toBe(403);
  expect((await winLoss(outsider)).status).toBe(403);
  const unknown = await call(managerA, 'GET /reports/sales/funnel?pipeline_key=retail');
  expect(unknown.body).toMatchObject({ code: 'UNKNOWN_PIPELINE' });
  expect((await call(managerA, 'GET /reports/sales/win-loss')).status).toBe(400);
});

it('SALE-009 leaves out amounts that a field policy hides from the caller', async () => {
  await pool.query(
    "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, 'crm.deal', 'amount', 'crm.deal.export', 'hide')",
    [tenant],
  );
  expect((await winLoss(agentA)).body).toEqual({
    pipeline_key: 'b2b',
    version,
    won: { deals: 1 },
    lost: { deals: 1 },
    win_rate: 0.5,
    lost_reasons: [{ reason: 'قیمت', deals: 1 }],
  });
  expect((await funnel(agentA)).body['open']).toEqual({ deals: 2 });
  expect((await winLoss(managerA)).body['won']).toEqual({ deals: 2, amount: 6500 });
  // T-565: the board follows the same policy.
  expect(await boardAmounts(agentA)).toEqual([null, null, null, null]);
  expect(await boardAmounts(managerA)).toEqual([500, 1000, 1000, 1500, 2000, 3000, 4000, 5000]);
});
