// Seed of the AT-15 ROI integration test (T-329; not exported): tenant with units A and B, a
// marketing manager per unit, an analyst and a content creator of unit A; campaigns Nowruz and
// Yalda (unit A) and Bahar (unit B); leads, a lead merge, contacts, a published pipeline and deals
// on the CRM projection (see roi.integration.test.ts for the expected figures).
import { randomUUID } from 'node:crypto';
import { recordAggregateId } from '@lavin/crm-adapter';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

type Json = Record<string, unknown>;
export const tenant = randomUUID();
export const people = {} as Record<'managerA' | 'analystA' | 'managerB' | 'creatorA', TestPerson>;
export const ids = { unitA: '', unitB: '', teamA: '', teamB: '', nowruz: '', yalda: '', bahar: '' };
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(issuer: TestIssuer) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'roi', 'بازده')", [
    tenant,
  ]);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const team = `INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3)
    RETURNING id`;
  ids.teamA = await one(team, [tenant, ids.unitA, 'تیم الف']);
  ids.teamB = await one(team, [tenant, ids.unitB, 'تیم ب']);
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await person('marketing_manager', ids.unitA);
  people.analystA = await person('analyst', ids.unitA);
  people.managerB = await person('marketing_manager', ids.unitB);
  people.creatorA = await person('content_creator', ids.unitA);
}

async function seedCampaigns() {
  const owner = people.managerA.id;
  const period = ['2027-01-01T00:00:00Z', '2027-03-01T00:00:00Z'];
  const campaign = async (unit: string, team: string, name: string) => {
    const workspace = await one(
      `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenant, unit, name, owner, ...period],
    );
    return one(
      `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, team_id, owner_id,
         name, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [tenant, unit, workspace, team, owner, name, ...period],
    );
  };
  ids.nowruz = await campaign(ids.unitA, ids.teamA, 'نوروز');
  ids.yalda = await campaign(ids.unitA, ids.teamA, 'یلدا');
  ids.bahar = await campaign(ids.unitB, ids.teamB, 'بهار');
}

const record = (
  entity: string,
  id: string,
  fields: Json,
  more: { team?: string; at?: string; deleted?: boolean } = {},
) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
       created_at, changed_at, deleted) VALUES ($1, $2, $3, 1, $4, $5, $6, $6, $7)`,
    [
      tenant,
      entity,
      id,
      more.team ?? ids.teamA,
      fields,
      more.at ?? '2027-01-20T08:00:00Z',
      more.deleted ?? false,
    ],
  );

async function seedLeads() {
  await record(
    'lead',
    '101',
    { status: 'converted', campaign_id: ids.nowruz, phone: '+989120000001' },
    { at: '2027-01-05T08:00:00Z' },
  );
  await record(
    'lead',
    '102',
    { status: 'new', campaign_id: ids.nowruz },
    { at: '2027-01-03T08:00:00Z', deleted: true },
  );
  await record(
    'lead',
    '103',
    { status: 'new', campaign_id: ids.yalda.toUpperCase() },
    { at: '2027-01-10T08:00:00Z' },
  );
  await record(
    'lead',
    '104',
    { status: 'converted', campaign_id: ids.yalda, email: 'buyer@example.com' },
    { at: '2027-01-12T08:00:00Z' },
  );
  await record('lead', '105', { status: 'converted' });
  await record('lead', '106', { status: 'new' }, { team: ids.teamB });
  await record('lead', '107', { status: 'new', campaign_id: randomUUID() });
  await record('lead', '108', { status: 'new', campaign_id: ids.bahar }, { team: ids.teamB });
  await pool.query(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status, merged_by)
     VALUES ($1, '103', '{102}', '{}', 'merged', $2)`,
    [tenant, people.managerA.id],
  );
}

async function seedDeals() {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [
      PIPELINES_KEY,
      tenant,
      JSON.stringify({
        pipelines: [
          {
            key: 'b2b',
            name: 'فروش',
            transitions: { new: ['won'] },
            stages: [
              { id: 'new', name: 'جدید', probability: 10 },
              { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
            ],
          },
        ],
      }),
      people.managerA.id,
    ],
  );
  await record('contact', '201', { title: 'م۱', phone: '+989120000001' });
  await record('contact', '202', { title: 'م۲', email: 'BUYER@example.com' });
  const lead = (id: string) => recordAggregateId(tenant, 'lead', id);
  const contact = (id: string) => recordAggregateId(tenant, 'contact', id);
  const deal = (id: string, fields: Json, team = ids.teamA) =>
    record('deal', id, { pipeline_key: 'b2b', pipeline_version: 1, ...fields }, { team });
  await deal('301', { stage: 'won', amount: 5_000_000, lead_id: lead('102') });
  await deal('302', { stage: 'won', amount: 3_000_000, contact_id: contact('201') });
  await deal('303', { stage: 'won', amount: 2_000_000, contact_id: contact('202') });
  await deal('304', { stage: 'won', amount: 1_000_000 });
  await deal('305', { stage: 'new', amount: 9_000_000, lead_id: lead('101') });
  await deal('306', { stage: 'won', amount: 4_000_000 }, ids.teamB);
}

export async function seedRoi(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await seedOrg(issuer);
  await seedCampaigns();
  await seedLeads();
  await seedDeals();
}
