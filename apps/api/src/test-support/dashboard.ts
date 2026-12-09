// Seed of the T-330 dashboard integration test (not exported): unit A with teams A1 and A2, unit B
// with team B1; a sales manager of team A1, an analyst and a content creator of unit A, a
// marketing manager of unit B and a super admin; leads, deals with their stage history (audit
// rows) and overdue tasks on each team (see dashboard.integration.test.ts for the expected figures).
import { randomUUID } from 'node:crypto';
import { recordAggregateId } from '@lavin/crm-adapter';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

type Json = Record<string, unknown>;
type Who = 'managerA1' | 'agentA1' | 'analystA' | 'creatorA' | 'marketingB' | 'admin';
export const tenant = randomUUID();
export const people = {} as Record<Who, TestPerson>;
export const ids = { unitA: '', unitB: '', teamA1: '', teamA2: '', teamB1: '', nowruz: '' };
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedUnits() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'dash', 'داشبورد')", [
    tenant,
  ]);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const team = `INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3)
    RETURNING id`;
  ids.teamA1 = await one(team, [tenant, ids.unitA, 'تیم الف۱']);
  ids.teamA2 = await one(team, [tenant, ids.unitA, 'تیم الف۲']);
  ids.teamB1 = await one(team, [tenant, ids.unitB, 'تیم ب۱']);
}

async function seedPeople(issuer: TestIssuer) {
  const inTeam = (role: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams: [ids.teamA1],
      businessUnitId: ids.unitA,
    });
  const inUnit = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA1 = await inTeam('sales_manager');
  people.agentA1 = await inTeam('sales_agent');
  people.analystA = await inUnit('analyst', ids.unitA);
  people.creatorA = await inUnit('content_creator', ids.unitA);
  people.marketingB = await inUnit('marketing_manager', ids.unitB);
  people.admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
}

async function seedCampaign() {
  const owner = people.analystA.id;
  const period = ['2027-01-01T00:00:00Z', '2027-03-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, ids.unitA, owner, ...period],
  );
  ids.nowruz = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, team_id, owner_id,
       name, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, 'نوروز', $6, $7) RETURNING id`,
    [tenant, ids.unitA, workspace, ids.teamA1, owner, ...period],
  );
}

const record = (
  entity: string,
  id: string,
  fields: Json,
  more: { team: string; at: string; owner?: string },
) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id,
       fields, created_at, changed_at, deleted) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $7, false)`,
    [tenant, entity, id, more.team, more.owner ?? null, fields, more.at],
  );

async function seedLeads() {
  const agent = people.agentA1.id;
  const ali = {
    full_name: 'علی رضایی',
    phone: '+989120000001',
    email: 'ali@example.com',
    company_name: 'شرکت الف',
  };
  const leadA1 = { team: ids.teamA1, owner: agent };
  await record(
    'lead',
    '101',
    { status: 'converted', utm_source: 'Bale', campaign_id: ids.nowruz, ...ali },
    { ...leadA1, at: '2027-01-05T08:00:00Z' },
  );
  const maryam = { full_name: 'مریم', phone: '+989120000002' };
  await record(
    'lead',
    '102',
    { status: 'new', source: 'form', ...maryam },
    { ...leadA1, at: '2027-01-10T08:00:00Z' },
  );
  await record(
    'lead',
    '103',
    { status: 'qualified', source: 'phone', full_name: 'رضا', phone: '+989120000003' },
    { team: ids.teamA2, at: '2027-01-12T08:00:00Z' },
  );
  await record(
    'lead',
    '104',
    { status: 'new', source: 'form', phone: '+989120000004' },
    { team: ids.teamB1, at: '2027-01-15T08:00:00Z' },
  );
  await record('lead', '105', { status: 'new' }, { ...leadA1, at: '2026-12-01T08:00:00Z' });
}

async function seedPipeline() {
  const pipelines = [
    {
      key: 'b2b',
      name: 'فروش',
      transitions: { new: ['won', 'lost'] },
      stages: [
        { id: 'new', name: 'جدید', probability: 10 },
        { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
        { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
      ],
    },
  ];
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [PIPELINES_KEY, tenant, JSON.stringify({ pipelines }), people.admin.id],
  );
}

/** The deal's creation and its move off `new`, as the CRM module audits them. */
async function history(id: string, created: string, moved: string) {
  const entity = recordAggregateId(tenant, 'deal', id);
  const audit = `INSERT INTO logs.audit_event (tenant_id, occurred_at, actor_type, actor_id, action,
      entity_type, entity_id, outcome, changes, correlation_id)
    VALUES ($1, $2, 'user', $3, $4, 'deal', $5, 'success', $6, gen_random_uuid())`;
  const actor = people.agentA1.id;
  await pool.query(audit, [tenant, created, actor, 'crm.deal.create', entity, null]);
  const changes = { from_stage: 'new', to_stage: 'won' };
  await pool.query(audit, [tenant, moved, actor, 'crm.deal.transition', entity, changes]);
}

async function seedDeals() {
  const deal = (id: string, fields: Json, more: { team: string; at: string; owner?: string }) =>
    record(
      'deal',
      id,
      { pipeline_key: 'b2b', pipeline_version: 1, title: `Deal ${id}`, ...fields },
      more,
    );
  const a1 = { team: ids.teamA1, owner: people.agentA1.id };
  await deal('301', { stage: 'won', amount: 5_000_000 }, { ...a1, at: '2027-01-06T08:00:00Z' });
  await deal(
    '302',
    { stage: 'lost', amount: 1_500_000, lost_reason: 'قیمت' },
    { ...a1, at: '2027-01-07T08:00:00Z' },
  );
  await deal('303', { stage: 'new', amount: 2_000_000 }, { ...a1, at: '2027-01-08T08:00:00Z' });
  await deal(
    '304',
    { stage: 'won', amount: 7_000_000 },
    { team: ids.teamA2, at: '2027-01-09T08:00:00Z' },
  );
  await deal(
    '305',
    { stage: 'won', amount: 1_000_000 },
    { team: ids.teamB1, at: '2027-01-09T08:00:00Z' },
  );
  await history('301', '2027-01-06T08:00:00Z', '2027-01-08T08:00:00Z');
  await history('304', '2027-01-09T08:00:00Z', '2027-01-13T08:00:00Z');
}

async function seedTasks() {
  const board = await one(
    `INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'sales', 'فروش', $2)
     RETURNING id`,
    [tenant, ids.teamA1],
  );
  const column = `INSERT INTO task.board_column (board_id, key, name, position, is_terminal)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`;
  const open = await one(column, [board, 'todo', 'انجام', 0, false]);
  const done = await one(column, [board, 'done', 'انجام‌شده', 1, true]);
  const task = `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, due_at,
      sla_due_at, assignee_id, team_id, business_unit_id)
    VALUES ($1, $2, $3, 'standalone', 'پیگیری', $4, $5, $6, $7, $8)`;
  const past = '2020-01-01T00:00:00Z';
  const agent = people.agentA1.id;
  await pool.query(task, [tenant, board, open, past, null, agent, ids.teamA1, ids.unitA]);
  await pool.query(task, [tenant, board, open, null, past, null, ids.teamA2, ids.unitA]);
  await pool.query(task, [tenant, board, done, past, null, agent, ids.teamA1, ids.unitA]);
  await pool.query(task, [tenant, board, open, '2999-01-01', null, agent, ids.teamA1, ids.unitA]);
}

export async function seedDashboard(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await seedUnits();
  await seedPeople(issuer);
  await seedCampaign();
  await seedLeads();
  await seedPipeline();
  await seedDeals();
  await seedTasks();
}
