// @integration — T-328 analytics data model (ADR-008 §3) on a migrated DB, as the app role: the
// lead funnel/source view and the campaign touch facts match the base tables after a refresh
// (deleted leads out, a lead merged into another counts as a touch of the kept lead, an unknown
// campaign id is no touch, the day is the tenant's local day), carry tenant/unit/team/owner on
// every row, show a new lead with UTM only after the next refresh, and a refresh in progress
// blocks neither reads of the views nor writes to the projection. The app role reads the views
// and refreshes them only through the database functions.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshSalesAnalytics } from './modules/crm/index.ts';
import { refreshMarketingAnalytics } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let stop: () => Promise<void>;
const ids = { unitA: '', unitB: '', teamA: '', teamB: '', owner: '', nowruz: '', yalda: '' };

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

interface LeadSeed {
  team?: string;
  createdAt?: string | null;
  deleted?: boolean;
}

const lead = (id: string, fields: Record<string, unknown>, seed: LeadSeed = {}) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id,
       fields, created_at, changed_at, deleted)
     VALUES ($1, 'lead', $2, 1, $3, $4, $5, $6, '2027-02-01T08:00:00Z', $7)`,
    [
      tenant,
      id,
      seed.team ?? ids.teamA,
      ids.owner,
      fields,
      seed.createdAt === undefined ? '2027-01-10T10:00:00Z' : seed.createdAt,
      seed.deleted ?? false,
    ],
  );

async function seedOrg() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'an', 'تحلیل')", [tenant]);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const team =
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id';
  ids.teamA = await one(team, [tenant, ids.unitA, 'فروش الف']);
  ids.teamB = await one(team, [tenant, ids.unitB, 'فروش ب']);
  ids.owner = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, 'sara', 'سارا', 'local', $3) RETURNING id`,
    [tenant, randomUUID(), ids.unitA],
  );
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, '2027-01-01', '2027-03-01') RETURNING id`,
    [tenant, ids.unitA, ids.owner],
  );
  const campaign = `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, team_id,
      owner_id, name, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6, '2027-01-01', '2027-03-01')
    RETURNING id`;
  ids.nowruz = await one(campaign, [tenant, ids.unitA, workspace, ids.teamA, ids.owner, 'نوروز']);
  ids.yalda = await one(campaign, [tenant, ids.unitA, workspace, ids.teamA, ids.owner, 'یلدا']);
}

async function seedLeads() {
  const bale = { utm_source: ' Bale ', utm_campaign: 'nowruz_sale' };
  // 21:00 UTC = 00:30 next day in Tehran
  await lead(
    '1',
    { status: 'new', source: 'form', campaign_id: ids.nowruz, ...bale },
    {
      createdAt: '2027-01-10T21:00:00Z',
    },
  );
  await lead('2', { status: 'converted', source: 'form', campaign_id: ids.nowruz, ...bale });
  await lead('3', { status: 'qualified', source: 'phone' }, { team: ids.teamB });
  await lead('4', { status: 'new', source: 'manual', campaign_id: 'not-a-uuid' });
  await lead(
    '5',
    { status: 'new', source: 'form', campaign_id: randomUUID() },
    { createdAt: null },
  );
  await lead('6', { status: 'new', source: 'form', campaign_id: ids.yalda }, { deleted: true });
  const merged = { utm_source: 'rubika', campaign_id: ids.yalda.toUpperCase() };
  await lead('7', { status: 'new', source: 'form', ...merged }, { deleted: true });
  await pool.query(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status,
       merged_by, created_at) VALUES ($1, '3', '{7}', '{}', 'merged', $2, '2027-01-20T08:00:00Z')`,
    [tenant, ids.owner],
  );
}

async function refresh() {
  await refreshSalesAnalytics(pool);
  await refreshMarketingAnalytics(pool);
}

const count = async (sql: string) =>
  Number((await pool.query<{ n: string }>(sql, [tenant])).rows[0]?.n);
const daily = () =>
  count('SELECT coalesce(sum(leads), 0) AS n FROM sale.lead_daily WHERE tenant_id = $1');
const touches = () => count('SELECT count(*) AS n FROM mktg.campaign_touch WHERE tenant_id = $1');

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  stop = async () => {
    await pool.end();
    await started.database.container.stop();
  };
  await seedOrg();
  await seedLeads();
}, 600_000);

afterAll(async () => {
  await stop();
});

describe('analytics data model (T-328)', () => {
  it('views are empty until refreshed, then match the base tables', async () => {
    expect(await daily()).toBe(0);
    await refresh();
    const live = await count(
      "SELECT count(*) AS n FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'lead' AND NOT deleted",
    );
    expect(live).toBe(5);
    expect(await daily()).toBe(live);
    const byStatus = await pool.query<{ status: string; n: string }>(
      `SELECT status, sum(leads) AS n FROM sale.lead_daily WHERE tenant_id = $1 GROUP BY status
        ORDER BY status`,
      [tenant],
    );
    expect(byStatus.rows.map((row) => [row.status, Number(row.n)])).toEqual([
      ['converted', 1],
      ['new', 3],
      ['qualified', 1],
    ]);
    expect(await touches()).toBe(3); // leads 1, 2 and the merged 7; not 4/5 (no campaign), not 6
  });

  it('keeps day, campaign, channel and scope columns on every row', async () => {
    const rows = await pool.query(
      `SELECT business_unit_id, team_id, owner_user_id, to_char(day, 'YYYY-MM-DD') AS day,
              campaign_id, channel, source, status, leads::int AS leads
         FROM sale.lead_daily WHERE tenant_id = $1 ORDER BY day, status, channel`,
      [tenant],
    );
    const scopeA = { business_unit_id: ids.unitA, team_id: ids.teamA, owner_user_id: ids.owner };
    const nowruz = { campaign_id: ids.nowruz, channel: 'bale', source: 'form' };
    expect(rows.rows).toEqual([
      { ...scopeA, ...nowruz, day: '2027-01-10', status: 'converted', leads: 1 },
      {
        ...scopeA,
        campaign_id: null,
        channel: 'manual',
        source: 'manual',
        day: '2027-01-10',
        status: 'new',
        leads: 1,
      },
      {
        business_unit_id: ids.unitB,
        team_id: ids.teamB,
        owner_user_id: ids.owner,
        campaign_id: null,
        channel: 'phone',
        source: 'phone',
        day: '2027-01-10',
        status: 'qualified',
        leads: 1,
      },
      { ...scopeA, ...nowruz, day: '2027-01-11', status: 'new', leads: 1 },
      {
        ...scopeA,
        campaign_id: expect.any(String),
        channel: 'form',
        source: 'form',
        day: '2027-02-01',
        status: 'new',
        leads: 1,
      },
    ]);
  });

  it('records each campaign touch with the campaign scope; a merged lead touches the kept one', async () => {
    const rows = await pool.query(
      `SELECT touch_record_id, lead_record_id, campaign_id, business_unit_id, team_id, owner_id,
              utm_source, utm_campaign, touched_at
         FROM mktg.campaign_touch WHERE tenant_id = $1 ORDER BY touch_record_id`,
      [tenant],
    );
    const scope = { business_unit_id: ids.unitA, team_id: ids.teamA, owner_id: ids.owner };
    expect(rows.rows).toEqual([
      {
        touch_record_id: '1',
        lead_record_id: '1',
        campaign_id: ids.nowruz,
        ...scope,
        utm_source: 'bale',
        utm_campaign: 'nowruz_sale',
        touched_at: new Date('2027-01-10T21:00:00Z'),
      },
      {
        touch_record_id: '2',
        lead_record_id: '2',
        campaign_id: ids.nowruz,
        ...scope,
        utm_source: 'bale',
        utm_campaign: 'nowruz_sale',
        touched_at: new Date('2027-01-10T10:00:00Z'),
      },
      {
        touch_record_id: '7',
        lead_record_id: '3',
        campaign_id: ids.yalda,
        ...scope,
        utm_source: 'rubika',
        utm_campaign: null,
        touched_at: new Date('2027-01-10T10:00:00Z'),
      },
    ]);
  });

  it('shows a new lead with UTM after the next refresh', async () => {
    await lead('8', {
      status: 'new',
      source: 'form',
      campaign_id: ids.yalda,
      utm_source: 'rubika',
      utm_medium: 'post',
    });
    expect(await daily()).toBe(5);
    expect(await touches()).toBe(3);
    await refresh();
    expect(await daily()).toBe(6);
    const touch = await pool.query(
      "SELECT campaign_id, utm_source, utm_medium FROM mktg.campaign_touch WHERE tenant_id = $1 AND touch_record_id = '8'",
      [tenant],
    );
    expect(touch.rows).toEqual([
      { campaign_id: ids.yalda, utm_source: 'rubika', utm_medium: 'post' },
    ]);
    const channel = await count(
      `SELECT sum(leads) AS n FROM sale.lead_daily WHERE tenant_id = $1 AND channel = 'rubika'`,
    );
    expect(channel).toBe(1);
  });

  it('a refresh in progress blocks neither reads of the views nor projection writes', async () => {
    const refresher = await pool.connect();
    const reader = await pool.connect();
    try {
      await refresher.query('BEGIN');
      await refresher.query('SELECT sale.refresh_analytics(), mktg.refresh_analytics()');
      // the refresh holds its lock until commit; a reader must not wait for it
      await reader.query("SET lock_timeout = '2s'");
      const read = await reader.query<{ n: string }>(
        'SELECT (SELECT sum(leads) FROM sale.lead_daily WHERE tenant_id = $1) AS n, (SELECT count(*) FROM mktg.campaign_touch WHERE tenant_id = $1) AS t',
        [tenant],
      );
      expect(read.rows[0]).toEqual({ n: '6', t: '4' });
      await reader.query(
        `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
         VALUES ($1, 'lead', '9', 1, '{"status":"new","source":"api"}', now())`,
        [tenant],
      );
      await refresher.query('COMMIT');
    } finally {
      refresher.release();
      reader.release();
    }
    await refresh();
    expect(await daily()).toBe(7);
  });

  it('the app role reads the views but neither writes nor refreshes them directly', async () => {
    await expect(pool.query('REFRESH MATERIALIZED VIEW sale.lead_daily')).rejects.toThrow(/owner/);
    await expect(
      pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY mktg.campaign_touch'),
    ).rejects.toThrow(/owner/);
    await expect(pool.query('DELETE FROM sale.lead_daily')).rejects.toThrow();
  });
});
