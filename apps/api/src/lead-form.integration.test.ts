// @integration — T-321 lead forms on real Corteza: a marketer defines a form of a campaign with an
// approved landing draft; the public page gets the form and the approved text; a submission
// creates one lead (source form, campaign, normalized UTM, owner/team of the campaign) with a
// consent row per address carrying the consent text; the same Idempotency-Key gives one lead.
import { randomUUID } from 'node:crypto';
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { marketingRoutes } from './modules/marketing/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi(({ pool, audit, crm }) => [
  marketingRoutes({ pool, audit, crm, webUrl: 'https://crm.example.ir' }),
]);
const { call, people, pool, tenant, teamA, issuer } = api;
afterAll(() => api.stop(), 120_000);

const anonymous = { headers: {} } as unknown as TestPerson;
const ids = { unit: '', campaign: '', landing: '', article: '', form: '', code: '' };
let marketer: TestPerson;
const period = { starts_at: '2027-01-01T00:00:00+03:30', ends_at: '2027-03-01T00:00:00+03:30' };
const block = (type: string, text: string, assetId: string | null = null) => ({
  type,
  dir: 'auto',
  text,
  asset_id: assetId,
});

async function insertId(sql: string, values: unknown[]) {
  return String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
}

/** A `landing` draft whose version 1 is approved and version 2 is still a draft; an article. */
async function seedDrafts() {
  const brand = await insertId(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unit, 'برند'],
  );
  const draft = (format: string, title: string) =>
    insertId(
      `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id,
                               current_version)
       VALUES ($1, $2, $3, $4, $5, $6, 2) RETURNING id`,
      [tenant, ids.unit, brand, format, title, marketer.id],
    );
  ids.landing = await draft('landing', 'صفحهٔ نوروز');
  ids.article = await draft('article', 'مقاله');
  const version = `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
                   VALUES ($1, $2, $3, $4, $5)`;
  const approved = [
    block('heading', 'جشنوارهٔ نوروز'),
    block('image', '', randomUUID()),
    block('paragraph', 'تا پایان اسفند'),
  ];
  await pool.query(version, [ids.landing, 1, tenant, { blocks: approved }, marketer.id]);
  const unapproved = [block('heading', 'متن تأییدنشده')];
  await pool.query(version, [ids.landing, 2, tenant, { blocks: unapproved }, marketer.id]);
  await pool.query(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'approved', $3)`,
    [tenant, ids.landing, marketer.id],
  );
}

beforeAll(async () => {
  const unit = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE id = $1',
    [teamA],
  );
  ids.unit = String(unit.rows[0]?.business_unit_id);
  marketer = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'marketing_manager',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  const workspace = await call(marketer, 'POST /marketing/workspaces', {
    business_unit_id: ids.unit,
    name: 'نوروز',
    ...period,
  });
  const campaign = await call(marketer, 'POST /campaigns', {
    workspace_id: workspace.body['id'],
    name: 'فروش نوروز',
    team_id: teamA,
    ...period,
  });
  ids.campaign = String(campaign.body['id']);
  await seedDrafts();
}, 120_000);

const formsPath = () => `/campaigns/${ids.campaign}/lead-forms`;
const submit = (body: Json, key?: string) =>
  call(
    anonymous,
    `POST /public/marketing/forms/${ids.code}/submissions`,
    body,
    key ? { 'idempotency-key': key } : {},
  );
const leadsNamed = async (name: string) =>
  (await call(people.managerA, `GET /leads?q=${encodeURIComponent(name)}`)).body['items'] as Json[];

describe('T-321 lead forms', () => {
  it('defines a form with an approved landing draft of the unit; other drafts are 422', async () => {
    const payload = {
      title: 'ثبت‌نام جشنواره',
      fields: [{ name: 'full_name', required: true }, { name: 'email' }, { name: 'phone' }],
      consent_text: 'با دریافت پیام‌های تبلیغاتی موافقم.',
      landing_draft_id: ids.landing,
    };
    const article = await call(marketer, `POST ${formsPath()}`, {
      ...payload,
      landing_draft_id: ids.article,
    });
    expect(article).toMatchObject({ status: 422, body: { code: 'UNKNOWN_LANDING_DRAFT' } });
    const created = await call(marketer, `POST ${formsPath()}`, payload);
    expect(created.status).toBe(201);
    expect(created.etag).toBe('"1"');
    ids.form = String(created.body['id']);
    ids.code = String(created.body['code']);
    expect(ids.code).toMatch(/^[0-9A-Za-z]{10}$/);
    const outsider = await call(people.outsider, `POST ${formsPath()}`, payload);
    expect(outsider.status).toBe(403);
  });

  it('hides the forms from a marketing manager of another unit (404 + audit)', async () => {
    const otherUnit = await insertId(
      "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'واحد دیگر') RETURNING id",
      [tenant],
    );
    const stranger = await createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'marketing_manager',
      businessUnitId: otherUnit,
      scope: { type: 'business_unit', id: otherUnit },
    });
    expect((await call(stranger, `GET ${formsPath()}`)).status).toBe(404);
    const patch = await call(
      stranger,
      `PATCH ${formsPath()}/${ids.form}`,
      { status: 'closed' },
      { 'content-type': 'application/json', 'if-match': '"1"' },
    );
    expect(patch.status).toBe(404);
    expect(await api.denied(stranger, 'marketing.campaign.view')).toBe(1);
    expect(await api.denied(stranger, 'marketing.campaign.edit')).toBe(1);
  });

  it('serves the public form with the approved landing text only (no images)', async () => {
    const shown = await call(anonymous, `GET /public/marketing/forms/${ids.code}`);
    expect(shown.status).toBe(200);
    const page = `https://crm.example.ir/f/${ids.code}`;
    expect(shown.body).toEqual({
      title: 'ثبت‌نام جشنواره',
      fields: [
        { name: 'full_name', required: true },
        { name: 'email', required: false },
        { name: 'phone', required: false },
      ],
      consent_text: 'با دریافت پیام‌های تبلیغاتی موافقم.',
      landing: {
        title: 'صفحهٔ نوروز',
        blocks: [
          { type: 'heading', dir: 'auto', text: 'جشنوارهٔ نوروز' },
          { type: 'paragraph', dir: 'auto', text: 'تا پایان اسفند' },
        ],
      },
      // T-512: what search engines get, the facts the SEO audit checks.
      seo: {
        title: 'صفحهٔ نوروز',
        description: 'تا پایان اسفند',
        canonical: page,
        lang: 'fa',
        dir: 'rtl',
        hreflang: [
          { lang: 'fa', href: page },
          { lang: 'x-default', href: page },
        ],
        json_ld: {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: 'صفحهٔ نوروز',
          description: 'تا پایان اسفند',
          url: page,
          inLanguage: 'fa',
        },
      },
    });
    expect((await call(anonymous, 'GET /public/marketing/forms/AAAAAAAAAA')).status).toBe(404);
  });

  it('creates one lead with campaign, UTM and consent per address; a replay is one lead', async () => {
    const key = randomUUID();
    const body = {
      values: { full_name: 'سارا فرمی', email: 'Sara@Example.com', phone: '۰۹۱۲۱۲۳۴۵۶۷' },
      consent: true,
      utm: { source: 'Bale', campaign: 'Nowruz  Sale' },
    };
    const first = await submit(body, key);
    expect(first).toMatchObject({ status: 201, body: { status: 'received' } });
    const again = await submit(body, key);
    expect(again).toMatchObject({ status: 200, body: { status: 'received' } });
    const reused = await submit({ ...body, consent: false }, key);
    expect(reused).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    const leads = await leadsNamed('سارا فرمی');
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      source: 'form',
      campaign_id: ids.campaign,
      utm: { source: 'bale', campaign: 'nowruz_sale' },
      owner_id: marketer.id,
      team_id: teamA,
    });
    const { rows } = await pool.query(
      `SELECT id, channel, address, granted, purpose, evidence FROM cust.consent
        WHERE tenant_id = $1 AND evidence->>'lead_form_id' = $2 ORDER BY channel`,
      [tenant, ids.form],
    );
    const evidence = {
      lead_form_id: ids.form,
      consent_text: 'با دریافت پیام‌های تبلیغاتی موافقم.',
    };
    expect(rows.map(({ id: _id, ...row }) => row)).toEqual([
      {
        channel: 'email',
        address: 'sara@example.com',
        granted: true,
        purpose: 'marketing',
        evidence,
      },
      { channel: 'sms', address: '+989121234567', granted: true, purpose: 'marketing', evidence },
    ]);
    expect(leads[0]?.['consent_id']).toBe(rows[0]?.id);
    const audit = await pool.query(
      `SELECT actor_type, actor_id FROM logs.audit_event
        WHERE tenant_id = $1 AND action = 'crm.lead.create' AND entity_id = $2`,
      [tenant, leads[0]?.['id']],
    );
    expect(audit.rows).toEqual([{ actor_type: 'system', actor_id: `lead_form:${ids.form}` }]);
  });

  it('refuses missing required fields and fields the form does not ask for', async () => {
    const missing = await submit({ values: { email: 'a@example.com' }, consent: false });
    expect(missing).toMatchObject({ status: 422, body: { code: 'FIELD_REQUIRED' } });
    const extra = await submit({
      values: { full_name: 'شرکتی', company_name: 'لاوین' },
      consent: false,
    });
    expect(extra).toMatchObject({ status: 422, body: { code: 'FIELD_NOT_IN_FORM' } });
  });

  it('closes the form under If-Match; a closed form is gone from the public routes', async () => {
    const path = `PATCH ${formsPath()}/${ids.form}`;
    const json = { 'content-type': 'application/json' };
    const stale = await call(marketer, path, { status: 'closed' }, { ...json, 'if-match': '"7"' });
    expect(stale.status).toBe(412);
    const closed = await call(marketer, path, { status: 'closed' }, { ...json, 'if-match': '"1"' });
    expect(closed).toMatchObject({ status: 200, etag: '"2"', body: { status: 'closed' } });
    expect((await call(anonymous, `GET /public/marketing/forms/${ids.code}`)).status).toBe(404);
    const late = await submit({ values: { full_name: 'دیرهنگام' }, consent: true });
    expect(late.status).toBe(404);
  });
});
