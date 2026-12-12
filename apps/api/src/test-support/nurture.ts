// Seed of the T-514 nurture integration test (not exported): a unit with a marketing manager, an
// e-mail channel account, a campaign touchpoint with short link `Nurture1`, contacts 801–804 with
// e-mail addresses and marketing e-mail consent for 801, 802 and 804 (803 has none).
import { randomUUID } from 'node:crypto';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

export const tenant = randomUUID();
export const ids = { unit: '', account: '', program: '', code: 'Nurture1' };
export const people = {} as { manager: TestPerson };
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

const EMAIL: Record<string, string> = {
  '801': 'a@example.ir',
  '802': 'b@example.ir',
  '803': 'c@example.ir',
  '804': 'd@example.ir',
};

/** A campaign touchpoint with the short link tracked by the nurture messages. */
async function seedLink() {
  const period = ['2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, ids.unit, people.manager.id, ...period],
  );
  const campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, 'پرورش', $5, $6) RETURNING id`,
    [tenant, ids.unit, workspace, people.manager.id, ...period],
  );
  const touchpoint = await one(
    `INSERT INTO mktg.touchpoint (tenant_id, business_unit_id, campaign_id, channel) VALUES ($1, $2, $3, 'email') RETURNING id`,
    [tenant, ids.unit, campaign],
  );
  await pool.query(
    `INSERT INTO mktg.short_link (tenant_id, business_unit_id, campaign_id, touchpoint_id, code, target_url, created_by)
     VALUES ($1, $2, $3, $4, $5, 'https://example.ir/offer', $6)`,
    [tenant, ids.unit, campaign, touchpoint, ids.code, people.manager.id],
  );
}

export async function seedNurture(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'nurture', 'پرورش')", [
    tenant,
  ]);
  ids.unit = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'واحد'],
  );
  people.manager = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'marketing_manager',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  ids.account = await one(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name) VALUES ($1, 'email', $2, 'خبرنامه') RETURNING id`,
    [tenant, randomUUID()],
  );
  await seedLink();
  for (const [id, email] of Object.entries(EMAIL))
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
       VALUES ($1, 'contact', $2, 1, $3, now())`,
      [tenant, id, { title: `مخاطب ${id}`, email }],
    );
  for (const id of ['801', '802', '804']) await consent(id, true);
}

export const consent = (contact: string, granted: boolean) =>
  pool.query(
    `INSERT INTO cust.consent (tenant_id, crm_contact_id, purpose, channel, granted, evidence, address)
     VALUES ($1, $2, 'marketing', 'email', $3, '{}', $4)`,
    [tenant, contact, granted, EMAIL[contact]],
  );
