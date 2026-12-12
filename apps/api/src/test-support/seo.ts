// Seed of the T-512 SEO audit integration test (not exported). Unit A: a marketing manager and an
// analyst; unit B: a marketing manager. Campaign A1 (unit A) has these lead forms:
// - AAAAAAAAAA, landing approved v1: a good page that links to BBBBBBBBBB (v2 is an unapproved
//   draft with a one-word paragraph, never shown);
// - BBBBBBBBBB, landing approved v1 with known faults: short description, one image without alt
//   text and a broken internal link (/f/ZZZZZZZZZZ); it links back to AAAAAAAAAA;
// - CCCCCCCCCC, closed; DDDDDDDDDD, titled «همایش», a landing with no approved version (only the
//   form shows: short title, no description, no page links to it).
// Campaign A2 is cancelled: its form EEEEEEEEEE is not public.
import { randomUUID } from 'node:crypto';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';

export const tenant = randomUUID();
export const people = {} as Record<'managerA' | 'analystA' | 'managerB', TestPerson>;
export const ids = { unitA: '', unitB: '', brand: '', drafts: {} as Record<string, string> };
export const GOOD_TEXT =
  'تا پایان اسفند با ثبت‌نام در این صفحه کد تخفیف ویژهٔ جشنواره را دریافت کنید و از ارسال رایگان بهره ببرید.';
let pool: pg.Pool;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrg(issuer: TestIssuer) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'seo', 'سئو')", [tenant]);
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
  people.analystA = await person('analyst', ids.unitA);
  people.managerB = await person('marketing_manager', ids.unitB);
  ids.brand = await one(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unitA, 'برند'],
  );
}

const block = (type: string, text: string) => ({
  type,
  dir: 'auto',
  text,
  asset_id: type === 'image' ? randomUUID() : null,
});

type Version = { blocks: ReturnType<typeof block>[]; approved: boolean };

/** A landing draft (drafts cannot be renamed) with its versions, the listed ones approved. */
export async function landing(key: string, title: string, versions: Version[]) {
  const draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id,
       current_version) VALUES ($1, $2, $3, 'landing', $4, $5, 1) RETURNING id`,
    [tenant, ids.unitA, ids.brand, title, people.managerA.id],
  );
  ids.drafts[key] = draft;
  await addVersions(draft, versions, 1);
  return draft;
}

/** Versions from `first` on; approving one marks the draft's earlier approved review published. */
export async function addVersions(draft: string, versions: Version[], first: number) {
  for (const [index, version] of versions.entries()) {
    const number = first + index;
    await pool.query(
      `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [draft, number, tenant, { blocks: version.blocks }, people.managerA.id],
    );
    await pool.query('UPDATE cntn.draft SET current_version = $2 WHERE id = $1', [draft, number]);
    if (!version.approved) continue;
    await pool.query(
      "UPDATE cntn.review SET status = 'published' WHERE draft_id = $1 AND status = 'approved'",
      [draft],
    );
    await pool.query(
      `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
         VALUES ($1, $2, $3, 'approved', $4)`,
      [tenant, draft, number, people.managerA.id],
    );
  }
}

export { block };

async function campaign(name: string, status: string) {
  const period = ['2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [tenant, ids.unitA, name, people.managerA.id, ...period],
  );
  return one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [tenant, ids.unitA, workspace, people.managerA.id, name, ...period, status],
  );
}

async function form(
  campaignId: string,
  code: string,
  more: { title: string; draft?: string; status?: string },
) {
  await pool.query(
    `INSERT INTO mktg.lead_form (tenant_id, business_unit_id, campaign_id, code, title, fields,
       consent_text, landing_draft_id, status, created_by)
     VALUES ($1, $2, $3, $4, $5, '[{"name": "full_name", "required": true}]', 'موافقم.', $6, $7, $8)`,
    [
      tenant,
      ids.unitA,
      campaignId,
      code,
      more.title,
      more.draft ?? null,
      more.status ?? 'active',
      people.managerA.id,
    ],
  );
}

async function seedPages() {
  const a1 = await campaign('کمپین یک', 'draft');
  const a2 = await campaign('کمپین لغوشده', 'cancelled');
  const good = await landing('good', 'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه', [
    {
      blocks: [
        block('paragraph', GOOD_TEXT),
        block('paragraph', 'صفحهٔ دوم جشنواره: /f/BBBBBBBBBB'),
      ],
      approved: true,
    },
    { blocks: [block('paragraph', 'پیش‌نویس')], approved: false },
  ]);
  const faulty = await landing('faulty', 'شرایط و جوایز جشنوارهٔ نوروزی', [
    {
      blocks: [
        block('paragraph', 'کوتاه.'),
        block(
          'paragraph',
          'بازگشت به /f/AAAAAAAAAA و صفحهٔ قدیمی /f/ZZZZZZZZZZ برای دیدن شرایط جشنواره',
        ),
        block('image', ''),
      ],
      approved: true,
    },
  ]);
  const unapproved = await landing('unapproved', 'عنوان پیش‌نویس منتشرنشده', [
    { blocks: [block('paragraph', GOOD_TEXT)], approved: false },
  ]);
  await form(a1, 'AAAAAAAAAA', { title: 'فرم یک', draft: good });
  await form(a1, 'BBBBBBBBBB', { title: 'فرم دو', draft: faulty });
  await form(a1, 'CCCCCCCCCC', { title: 'فرم بسته', status: 'closed' });
  await form(a1, 'DDDDDDDDDD', { title: 'همایش', draft: unapproved });
  await form(a2, 'EEEEEEEEEE', { title: 'فرم کمپین لغوشده' });
}

export async function seedSeo(db: pg.Pool, issuer: TestIssuer) {
  pool = db;
  await seedOrg(issuer);
  await seedPages();
}
