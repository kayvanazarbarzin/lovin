// Data for the web-vitals pages (T-416), written as the app role into the test database: one unit
// and team, break-glass as super_admin, a board with 60 cards, 40 webchat conversations, 200 leads
// for the dashboard, a workspace with a campaign, and a draft with a dozen blocks. Sizes are those
// of a busy team, so the pages render real lists, not empty states.
import { randomUUID } from 'node:crypto';
import { refreshSalesAnalytics } from '@lavin/api';
import type pg from 'pg';
import { receive } from './inbox-stack.ts';

async function one(pool: pg.Pool, sql: string, values: unknown[]) {
  const id = (await pool.query<{ id: string }>(sql, values)).rows[0]?.id;
  if (!id) throw new Error('seed row not written');
  return id;
}

export async function seedOrg(pool: pg.Pool, input: { tenant: string; subject: string }) {
  const { tenant } = input;
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const unit = await one(
    pool,
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'واحد فروش و بازاریابی') RETURNING id",
    [tenant],
  );
  const team = await one(
    pool,
    "INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'فروش') RETURNING id",
    [tenant, unit],
  );
  const user = await one(
    pool,
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local', $3) RETURNING id`,
    [tenant, input.subject, unit],
  );
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [team, user]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, user],
  );
  return { tenant, unit, team, user };
}
export type VitalsOrg = Awaited<ReturnType<typeof seedOrg>>;

const COLUMNS = ['جدید', 'در حال انجام', 'بازبینی', 'انجام شد'];

export async function seedBoard(pool: pg.Pool, org: VitalsOrg) {
  const board = await one(
    pool,
    "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'sales', 'کارهای فروش', $2) RETURNING id",
    [org.tenant, org.team],
  );
  const columns: string[] = [];
  for (const [position, name] of COLUMNS.entries()) {
    columns.push(
      await one(
        pool,
        `INSERT INTO task.board_column (board_id, key, name, position, is_terminal)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [board, `c${position}`, name, position, position === COLUMNS.length - 1],
      ),
    );
  }
  for (let n = 0; n < 60; n += 1) {
    await pool.query(
      `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, description, priority,
         assignee_id, team_id, business_unit_id, owner_id, position)
       VALUES ($1, $2, $3, 'standalone', $4, $5, $6, $7, $8, $9, $7, $10)`,
      [
        org.tenant,
        board,
        columns[n % columns.length],
        `پیگیری مشتری شمارهٔ ${n + 1}`,
        'تماس با مشتری و ثبت نتیجه در پرونده',
        (n % 5) + 1,
        org.user,
        org.team,
        org.unit,
        n,
      ],
    );
  }
  return board;
}

export async function seedConversations(pool: pg.Pool, org: VitalsOrg) {
  const account = await one(
    pool,
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status)
     VALUES ($1, 'webchat', $2, 'گفتگوی سایت', 'active') RETURNING id`,
    [org.tenant, `webchat-${randomUUID()}`],
  );
  for (let n = 0; n < 40; n += 1) {
    const text = `سلام، سفارش شمارهٔ ${1000 + n} کی ارسال می‌شود؟`;
    await receive(pool, { tenant: org.tenant, account, team: org.team, text });
  }
}

export async function seedLeads(pool: pg.Pool, org: VitalsOrg) {
  const statuses = ['new', 'contacted', 'qualified', 'converted', 'lost'];
  const sources = ['bale', 'form', 'website', 'phone'];
  for (let n = 0; n < 200; n += 1) {
    const at = new Date(Date.now() - (n % 28) * 86_400_000).toISOString();
    const fields = {
      status: statuses[n % statuses.length],
      utm_source: sources[n % sources.length],
      full_name: `مشتری ${n + 1}`,
    };
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
         created_at, changed_at) VALUES ($1, 'lead', $2, 1, $3, $4, $5, $5)`,
      [org.tenant, String(n + 1), org.team, fields, at],
    );
  }
  await refreshSalesAnalytics(pool);
}

export async function seedCampaign(pool: pg.Pool, org: VitalsOrg) {
  const starts = new Date(Date.now() + 7 * 86_400_000);
  const ends = new Date(starts.getTime() + 30 * 86_400_000);
  const workspace = await one(
    pool,
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, goal, owner_id, starts_at, ends_at, budget_amount)
     VALUES ($1, $2, 'نوروز ۱۴۰۶', 'فروش بیشتر در نوروز', $3, $4, $5, 5000000000) RETURNING id`,
    [org.tenant, org.unit, org.user, starts, ends],
  );
  return one(
    pool,
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, team_id, owner_id, name,
       objective, budget_amount, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, 'کمپین بهار', 'معرفی محصول تازه به مشتریان بله', 1000000000, $6, $7)
     RETURNING id`,
    [org.tenant, org.unit, workspace, org.team, org.user, starts, ends],
  );
}

export async function seedDraft(pool: pg.Pool, org: VitalsOrg) {
  const brand = await one(
    pool,
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند لاوین') RETURNING id",
    [org.tenant, org.unit],
  );
  const draft = await one(
    pool,
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'article', 'راهنمای خرید نوروزی', $4) RETURNING id`,
    [org.tenant, org.unit, brand, org.user],
  );
  const blocks = Array.from({ length: 12 }, (_, n) => ({
    type: n % 4 === 0 ? 'heading' : 'paragraph',
    dir: 'rtl',
    asset_id: null,
    text:
      n % 4 === 0
        ? `بخش ${n / 4 + 1}`
        : 'برای خرید نوروزی، سفارش‌ها را تا پانزدهم اسفند ثبت کنید تا به موقع برسند.',
  }));
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [draft, org.tenant, { blocks }, org.user],
  );
  return draft;
}
