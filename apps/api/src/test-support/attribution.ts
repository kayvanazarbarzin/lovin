// Seed of the T-506 attribution integration test (not exported). Settings: lookback 30 days,
// half-life 7. Unit A: campaigns X and Y; unit B: campaign Z. W = 2027-02-01T00:00Z.
// - Deal 401 (7,000,000, team A, contact 601) won at W by its audited move (its last change is a
//   day later). Its person: lead 501 (X, yektanet, W-14d), lead 502 merged into 501 (X, yektanet,
//   W-7d), lead 503 merged into 501 (Y, tapsell, W-40d: outside the window), a broadcast of a Y
//   touchpoint (UTM source bale) sent to contact 601 at W, and a Y touch one day after the win.
// - Deal 402 (1,000,000, team A, lead 504: Y, no UTM, 2027-01-10) won at its change 2027-01-20.
// - Deal 403 (2,000,000, team A, lead 505: X, 2026-11-01) won 2027-01-20: no touch in the window.
// - Deal 404 (5,000,000, team B, lead 506: Z, 2027-01-15) won 2027-01-20. Deal 405 is open.
import { randomUUID } from 'node:crypto';
import { recordAggregateId } from '@lavin/crm-adapter';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

type Json = Record<string, unknown>;
export const tenant = randomUUID();
export const people = {} as Record<'managerA' | 'analystA' | 'managerB', TestPerson>;
export const ids = { unitA: '', unitB: '', teamA: '', teamB: '', x: '', y: '', z: '' };
export const W = '2027-02-01T00:00:00.000Z';
const day = (offset: number) => new Date(Date.parse(W) + offset * 86_400_000).toISOString();
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(issuer: TestIssuer) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'attr', 'انتساب')", [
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
}

async function seedCampaigns() {
  const period = ['2026-10-01T00:00:00Z', '2027-03-01T00:00:00Z'];
  const campaign = async (unit: string, team: string, name: string) => {
    const workspace = await one(
      `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenant, unit, name, people.managerA.id, ...period],
    );
    return one(
      `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, team_id, owner_id,
         name, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [tenant, unit, workspace, team, people.managerA.id, name, ...period],
    );
  };
  ids.x = await campaign(ids.unitA, ids.teamA, 'ایکس');
  ids.y = await campaign(ids.unitA, ids.teamA, 'وای');
  ids.z = await campaign(ids.unitB, ids.teamB, 'زد');
}

const record = (entity: string, id: string, fields: Json, more: Json = {}) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
       created_at, changed_at, deleted) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8)`,
    [
      tenant,
      entity,
      id,
      more['team'] ?? ids.teamA,
      fields,
      more['at'] ?? '2027-01-20T00:00:00Z',
      more['changed'] ?? more['at'] ?? '2027-01-20T00:00:00Z',
      more['deleted'] ?? false,
    ],
  );

async function seedLeads() {
  const lead = (id: string, campaign: string, at: string, more: Json = {}) => {
    const { utm_source, ...row } = more;
    const fields = { status: 'new', campaign_id: campaign, ...(utm_source ? { utm_source } : {}) };
    return record('lead', id, fields, { at, ...row });
  };
  await lead('501', ids.x, day(-14), { utm_source: 'Yektanet' });
  await lead('502', ids.x, day(-7), { utm_source: 'yektanet', deleted: true });
  await lead('503', ids.y, day(-40), { utm_source: 'tapsell', deleted: true });
  await lead('507', ids.y, day(1), { utm_source: 'late', deleted: true });
  await lead('504', ids.y, '2027-01-10T00:00:00Z');
  await lead('505', ids.x, '2026-11-01T00:00:00Z');
  await lead('506', ids.z, '2027-01-15T00:00:00Z', { team: ids.teamB });
  await pool.query(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status, merged_by)
     VALUES ($1, '501', '{502,503,507}', '{}', 'merged', $2)`,
    [tenant, people.managerA.id],
  );
}

/** A Y touchpoint (UTM source bale) whose broadcast reached contact 601 at W. */
async function seedBroadcast() {
  const touchpoint = await one(
    `INSERT INTO mktg.touchpoint (tenant_id, business_unit_id, campaign_id, channel, utm)
     VALUES ($1, $2, $3, 'bale', '{"source": "bale"}') RETURNING id`,
    [tenant, ids.unitA, ids.y],
  );
  const account = await one(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name)
     VALUES ($1, 'bale', $2, 'بله') RETURNING id`,
    [tenant, randomUUID()],
  );
  const broadcast = await one(
    `INSERT INTO chnl.broadcast (tenant_id, account_id, body, contact_ids, created_by, touchpoint_id)
     VALUES ($1, $2, 'سلام', '{601}', $3, $4) RETURNING id`,
    [tenant, account, people.managerA.id, touchpoint],
  );
  await pool.query(
    `INSERT INTO chnl.broadcast_recipient (tenant_id, broadcast_id, crm_contact_id, status, created_at)
     VALUES ($1, $2, '601', 'requested', $3)`,
    [tenant, broadcast, W],
  );
}

async function seedSettings() {
  const value = (key: string, json: unknown) =>
    pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
      [key, tenant, JSON.stringify(json), people.managerA.id],
    );
  await value('marketing.attribution', { lookback_days: 30, half_life_days: 7 });
  await value(PIPELINES_KEY, {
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
  });
}

async function seedDeals() {
  const lead = (id: string) => recordAggregateId(tenant, 'lead', id);
  const deal = (id: string, fields: Json, more: Json = {}) =>
    record('deal', id, { pipeline_key: 'b2b', pipeline_version: 1, stage: 'won', ...fields }, more);
  const contact = recordAggregateId(tenant, 'contact', '601');
  await deal(
    '401',
    { amount: 7_000_000, lead_id: lead('502'), contact_id: contact },
    {
      changed: day(1),
    },
  );
  await deal('402', { amount: 1_000_000, lead_id: lead('504') });
  await deal('403', { amount: 2_000_000, lead_id: lead('505') });
  await deal('404', { amount: 5_000_000, lead_id: lead('506') }, { team: ids.teamB });
  await deal('405', { amount: 9_000_000, lead_id: lead('501'), stage: 'new' });
  await pool.query(
    `INSERT INTO logs.audit_event (tenant_id, occurred_at, actor_type, actor_id, action,
       entity_type, entity_id, outcome, changes, correlation_id)
     VALUES ($1, $2, 'user', $3, 'crm.deal.transition', 'deal', $4, 'success', $5,
             gen_random_uuid())`,
    [
      tenant,
      W,
      people.managerA.id,
      recordAggregateId(tenant, 'deal', '401'),
      { from_stage: 'new', to_stage: 'won' },
    ],
  );
}

export async function seedAttribution(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await seedOrg(issuer);
  await seedCampaigns();
  await seedLeads();
  await seedBroadcast();
  await seedSettings();
  await seedDeals();
}
