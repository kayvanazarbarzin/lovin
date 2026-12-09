// @integration — T-327 content performance with provenance (PRD CNT-013, AT-15 rule) on a migrated
// DB with the real matrix: a Rubika target published by hand for a campaign touchpoint with a
// short link shows its human clicks (source short_link), the one live lead of the campaign whose
// UTM matches the touchpoint (source crm), conversions from that lead's status, and impressions
// unknown (no channel statistics) — never 0. A Bale target of a draft without campaign or short
// link shows clicks, leads and conversions unknown with the reason. Collecting again refreshes
// values and fetch times. Every metric in every answer is a value with source + fetched_at or
// unknown with a reason. Other units see nothing; a role without marketing analytics gets 403.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { collectContentMetrics, marketingRoutes } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const people = {} as Record<'managerA' | 'managerB' | 'creatorA', TestPerson>;
const ids = { unitA: '', unitB: '', brand: '', rubika: '', bale: '', campaign: '', touchpoint: '' };
const drafts = { campaign: '', plain: '' };
const UTM = { source: 'rubika', campaign: 'nowruz_sale' };

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cm', 'سنجش')", [tenant]);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await person('marketing_manager', ids.unitA);
  people.managerB = await person('marketing_manager', ids.unitB);
  people.creatorA = await person('content_creator', ids.unitA);
}

async function seedAccounts() {
  const kek = kekFromBytes(randomBytes(32));
  for (const provider of ['rubika', 'bale'] as const) {
    const name = `chnl.${provider}_news`;
    await storeSecret(pool, kek, { tenantId: tenant, name }, 'token');
    ids[provider] = await one(
      `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, credential_ref,
         capabilities, status)
       SELECT $1, $2, $3, $2, id, '{}', 'active' FROM conf.secret_ref
        WHERE tenant_id = $1 AND name = $4 RETURNING id`,
      [tenant, provider, randomUUID(), name],
    );
  }
}

async function seedCampaign() {
  const owner = people.managerA.id;
  const period = ['2027-01-01T00:00:00Z', '2027-03-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'نوروز', $3, $4, $5) RETURNING id`,
    [tenant, ids.unitA, owner, ...period],
  );
  ids.campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'کمپین نوروز', $5, $6) RETURNING id`,
    [tenant, ids.unitA, workspace, owner, ...period],
  );
  ids.touchpoint = await one(
    `INSERT INTO mktg.touchpoint (tenant_id, business_unit_id, campaign_id, channel, utm)
     VALUES ($1, $2, $3, 'rubika', $4) RETURNING id`,
    [tenant, ids.unitA, ids.campaign, UTM],
  );
  const link = await one(
    `INSERT INTO mktg.short_link (tenant_id, business_unit_id, campaign_id, touchpoint_id, code,
       target_url, utm, created_by) VALUES ($1, $2, $3, $4, 'Ab12Cd34', 'https://shop.example', $5, $6)
     RETURNING id`,
    [tenant, ids.unitA, ids.campaign, ids.touchpoint, UTM, owner],
  );
  await clicks(link, [false, false, true]);
}

const clicks = async (link: string, bots: boolean[]) => {
  for (const isBot of bots)
    await pool.query(
      'INSERT INTO mktg.link_click (tenant_id, short_link_id, is_bot) VALUES ($1, $2, $3)',
      [tenant, link, isBot],
    );
};

/** An approved one-version draft with one published target on `account`. */
async function publishedDraft(input: {
  campaign: string | null;
  account: string;
  touchpoint?: string;
}) {
  const owner = people.managerA.id;
  const draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id, campaign_id)
     VALUES ($1, $2, $3, 'caption', 'جشنواره', $4, $5) RETURNING id`,
    [tenant, ids.unitA, ids.brand, owner, input.campaign],
  );
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, '{"blocks": []}', $3)`,
    [draft, tenant, owner],
  );
  const review = await one(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'exported', $3) RETURNING id`,
    [tenant, draft, owner],
  );
  await pool.query(
    `INSERT INTO cntn.publication (tenant_id, business_unit_id, review_id, draft_id, version_number,
       account_id, chat_id, status, method, provider_ref, evidence_url, evidence_by, evidence_at,
       requested_by, touchpoint_id)
     VALUES ($1, $2, $3, $4, 1, $5, '@lavin_news', 'published', 'manual', NULL,
       'https://rubika.ir/lavin_news/1', $6, now(), $6, $7)`,
    [tenant, ids.unitA, review, draft, input.account, owner, input.touchpoint ?? null],
  );
  return draft;
}

/** Leads on the CRM projection: only the first matches the campaign and the touchpoint's UTM. */
async function seedLeads() {
  const lead = (id: string, fields: object, deleted = false) =>
    pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at, deleted)
       VALUES ($1, 'lead', $2, 1, $3, now(), $4)`,
      [tenant, id, fields, deleted],
    );
  const utm = { utm_source: 'rubika', utm_campaign: 'nowruz_sale' };
  await lead('1001', { status: 'new', campaign_id: ids.campaign, ...utm });
  await lead('1002', { status: 'new', campaign_id: ids.campaign, ...utm }, true); // deleted
  await lead('1003', { status: 'new', campaign_id: ids.campaign, utm_source: 'bale' });
  await lead('1004', { status: 'converted', campaign_id: randomUUID(), ...utm });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedOrg(issuer);
  await seedAccounts();
  ids.brand = await one(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unitA, 'برند الف'],
  );
  await seedCampaign();
  drafts.campaign = await publishedDraft({
    campaign: ids.campaign,
    account: ids.rubika,
    touchpoint: ids.touchpoint,
  });
  drafts.plain = await publishedDraft({ campaign: null, account: ids.bale });
  await seedLeads();
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [marketingRoutes({ pool, audit, webUrl: 'https://crm.example.ir' })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

type Metric = { status: 'known' | 'unknown'; value?: number; source?: string; reason?: string };
type Target = { publication_id: string; metrics: Record<string, Metric & Record<string, unknown>> };

async function metrics(who: TestPerson, draftId: string) {
  const reply = await app.inject({
    method: 'GET',
    url: `/api/v1/marketing/content-metrics?draft_id=${draftId}`,
    headers: who.headers,
  });
  return { status: reply.statusCode, items: (reply.json() as { items?: Target[] }).items ?? [] };
}

/** Every metric has provenance: a value with source + fetched_at, or unknown with a reason. */
function expectProvenance(targets: Target[]) {
  for (const target of targets)
    for (const metric of Object.values(target.metrics)) {
      if (metric.status === 'known') {
        expect(metric).toMatchObject({ value: expect.any(Number), source: expect.any(String) });
        expect(Number.isNaN(Date.parse(String(metric['fetched_at'])))).toBe(false);
      } else {
        expect(metric).toMatchObject({ reason: expect.any(String) });
        expect(metric).not.toHaveProperty('value');
      }
    }
}

describe('T-327 content metrics with provenance', () => {
  it('counts short-link clicks and campaign leads; impressions stay unknown on Rubika', async () => {
    const at = new Date('2027-01-10T08:00:00Z');
    expect(await collectContentMetrics({ pool, tenantId: tenant, now: () => at })).toBe(false);
    const { status, items } = await metrics(people.managerA, drafts.campaign);
    expect(status).toBe(200);
    expect(items).toHaveLength(1);
    expect(items[0]?.metrics).toEqual({
      impressions: {
        status: 'unknown',
        reason: 'channel_statistics_unavailable',
        checked_at: at.toISOString(),
      },
      clicks: { status: 'known', value: 2, source: 'short_link', fetched_at: at.toISOString() },
      leads: { status: 'known', value: 1, source: 'crm', fetched_at: at.toISOString() },
      conversions: { status: 'known', value: 0, source: 'crm', fetched_at: at.toISOString() },
    });
    expectProvenance(items);
  });

  it('shows unknown with the reason where a target has no campaign or short link', async () => {
    const { items } = await metrics(people.managerA, drafts.plain);
    expect(items[0]?.metrics).toMatchObject({
      impressions: { status: 'unknown', reason: 'channel_statistics_unavailable' },
      clicks: { status: 'unknown', reason: 'no_short_link' },
      leads: { status: 'unknown', reason: 'no_campaign' },
      conversions: { status: 'unknown', reason: 'no_campaign' },
    });
    expectProvenance(items);
  });

  it('refreshes values and fetch times on the next collection', async () => {
    const link = await one("SELECT id FROM mktg.short_link WHERE code = 'Ab12Cd34'", []);
    await clicks(link, [false, true]);
    await pool.query(
      `UPDATE sale.crm_record SET fields = fields || '{"status": "converted"}'
        WHERE tenant_id = $1 AND record_id = '1001'`,
      [tenant],
    );
    const at = new Date('2027-01-11T08:00:00Z');
    await collectContentMetrics({ pool, tenantId: tenant, now: () => at });
    const { items } = await metrics(people.managerA, drafts.campaign);
    expect(items[0]?.metrics).toMatchObject({
      clicks: { value: 3, fetched_at: at.toISOString() },
      leads: { value: 1 },
      conversions: { status: 'known', value: 1, source: 'crm' },
    });
    const rows = await pool.query('SELECT 1 FROM mktg.content_metric WHERE tenant_id = $1', [
      tenant,
    ]);
    expect(rows.rowCount).toBe(8); // 2 targets × 4 metrics, updated in place
  });

  it('shows nothing to other units and refuses roles without marketing analytics', async () => {
    expect(await metrics(people.managerB, drafts.campaign)).toEqual({ status: 200, items: [] });
    expect((await metrics(people.creatorA, drafts.campaign)).status).toBe(403);
  });
});
