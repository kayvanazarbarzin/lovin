// Seed of the T-507 cohort integration test (not exported). Unit A with teams A1 and A2; a sales
// manager of each team and an analyst of unit A. Jalali months in Tehran: Mehr 1405 starts
// 2026-09-22T20:30Z, Aban 2026-10-22T20:30Z, Azar 2026-11-21T20:30Z. Team A1 unless noted:
// Leads 100x = Lx, deals 200x = Dx (D4b = 2014).
// - L1 Mehr, deal D1 1,000,000 won in Mehr by its audited move (its last change is in Azar);
// - L2 Mehr, deal D2 3,000,000 (account in territory T1) won in Azar;
// - L3 Mehr, converted through L7 (merged into L3): deal D6 600,000 won in Azar;
// - L8 Mehr, no deal; L4 Aban, deals D4 2,000,000 won in Aban and D4b 500,000 won in Azar;
// - L5 Aban (team A2), deal D5 4,000,000 (team A2) won in Aban; D9 is open.
import { randomUUID } from 'node:crypto';
import { recordAggregateId } from '@lavin/crm-adapter';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

type Json = Record<string, unknown>;
export const tenant = randomUUID();
export const people = {} as Record<'manager1' | 'manager2' | 'analyst', TestPerson>;
export const ids = { unitA: '', teamA1: '', teamA2: '', territory: '' };
export const MEHR = '2026-09-22T20:30:00.000Z';
export const AZAR = '2026-11-21T20:30:00.000Z';
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(issuer: TestIssuer) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cohort', 'هم‌گروه')", [
    tenant,
  ]);
  ids.unitA = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'واحد الف'],
  );
  const team = `INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3)
    RETURNING id`;
  ids.teamA1 = await one(team, [tenant, ids.unitA, 'تیم یک']);
  ids.teamA2 = await one(team, [tenant, ids.unitA, 'تیم دو']);
  const manager = (teamId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'sales_manager',
      teams: [teamId],
      businessUnitId: ids.unitA,
    });
  people.manager1 = await manager(ids.teamA1);
  people.manager2 = await manager(ids.teamA2);
  people.analyst = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'analyst',
    businessUnitId: ids.unitA,
    scope: { type: 'business_unit', id: ids.unitA },
  });
}

const record = (entity: string, id: string, fields: Json, more: Json) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
       created_at, changed_at, deleted) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8)`,
    [
      tenant,
      entity,
      id,
      more['team'] ?? ids.teamA1,
      fields,
      more['at'],
      more['changed'] ?? more['at'],
      more['deleted'] ?? false,
    ],
  );

async function seedLeads() {
  const lead = (id: string, at: string, more: Json = {}) =>
    record('lead', id, { status: 'new' }, { at, ...more });
  await lead('1001', '2026-09-23T08:00:00Z');
  await lead('1002', '2026-09-25T08:00:00Z');
  await lead('1003', '2026-10-01T08:00:00Z');
  await lead('1008', '2026-10-10T08:00:00Z');
  await lead('1004', '2026-10-24T08:00:00Z');
  await lead('1005', '2026-10-25T08:00:00Z', { team: ids.teamA2 });
  await lead('1007', '2026-10-02T08:00:00Z', { deleted: true });
  await pool.query(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status, merged_by)
     VALUES ($1, '1003', '{1007}', '{}', 'merged', $2)`,
    [tenant, people.manager1.id],
  );
}

/** Territory T1 = group G1, whose member is the account of deal D2. */
async function seedTerritory(account: string) {
  const group = await one(
    `INSERT INTO sale.customer_group (tenant_id, key, name, kind) VALUES ($1, 'g1', 'گروه یک',
       'manual') RETURNING id`,
    [tenant],
  );
  await pool.query(
    `INSERT INTO sale.customer_group_member (tenant_id, group_id, record_id, account_id, manual)
     VALUES ($1, $2, 'A1', $3, 'include')`,
    [tenant, group, account],
  );
  ids.territory = await one(
    `INSERT INTO sale.territory (tenant_id, name, group_ids) VALUES ($1, 'شمال', $2) RETURNING id`,
    [tenant, [group]],
  );
}

async function seedPipeline() {
  const pipeline = {
    key: 'b2b',
    name: 'فروش',
    transitions: { new: ['won'] },
    stages: [
      { id: 'new', name: 'جدید', probability: 10 },
      { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    ],
  };
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [PIPELINES_KEY, tenant, JSON.stringify({ pipelines: [pipeline] }), people.manager1.id],
  );
}

/** D1's audited move onto `won` in Mehr. */
const auditWin = () =>
  pool.query(
    `INSERT INTO logs.audit_event (tenant_id, occurred_at, actor_type, actor_id, action,
       entity_type, entity_id, outcome, changes, correlation_id)
     VALUES ($1, '2026-09-30T08:00:00Z', 'user', $2, 'crm.deal.transition', 'deal', $3,
             'success', $4, gen_random_uuid())`,
    [
      tenant,
      people.manager1.id,
      recordAggregateId(tenant, 'deal', '2001'),
      { from_stage: 'new', to_stage: 'won' },
    ],
  );

async function seedDeals() {
  await seedPipeline();
  const account = randomUUID();
  const deal = (id: string, lead: string, fields: Json, more: Json) =>
    record(
      'deal',
      id,
      {
        pipeline_key: 'b2b',
        pipeline_version: 1,
        stage: 'won',
        lead_id: recordAggregateId(tenant, 'lead', lead),
        ...fields,
      },
      more,
    );
  await deal('2001', '1001', { amount: 1_000_000 }, { at: '2026-09-24T08:00:00Z', changed: AZAR });
  await deal(
    '2002',
    '1002',
    { amount: 3_000_000, account_id: account },
    { at: '2026-11-25T08:00:00Z' },
  );
  await deal('2006', '1007', { amount: 600_000 }, { at: '2026-12-01T08:00:00Z' });
  await deal('2004', '1004', { amount: 2_000_000 }, { at: '2026-10-30T08:00:00Z' });
  await deal('2014', '1004', { amount: 500_000 }, { at: '2026-12-01T08:00:00Z' });
  await deal(
    '2005',
    '1005',
    { amount: 4_000_000 },
    { at: '2026-10-28T08:00:00Z', team: ids.teamA2 },
  );
  await deal('2009', '1008', { amount: 9_000_000, stage: 'new' }, { at: '2026-10-28T08:00:00Z' });
  await auditWin();
  await seedTerritory(account);
}

export async function seedCohorts(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await seedOrg(issuer);
  await seedLeads();
  await seedDeals();
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.sales.forecast', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [tenant, people.manager1.id],
  );
}
