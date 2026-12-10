// What the AT-12 scenario starts from (T-333), written as the migrator into a fresh offline stack:
// the tenant, a unit with a content and a support team, the content board (BPM outcome columns),
// a brand, the BPMN definitions in Flowable, four people, and a Bale account that was verified
// while online (before the cut) with one inbound conversation assigned to the support agent.
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { storeInbound } from '@lavin/channel-gateway';
import { loadKek, storeSecret } from '@lavin/settings';
import { flowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import { waitFor } from './http.ts';
import { createUser, type RealmUser } from './keycloak.ts';

type Pool = pg.Pool;

const COLUMNS: [key: string, name: string, outcome: string | null, terminal: boolean][] = [
  ['awaiting', 'در انتظار', null, false],
  ['reviewed', 'بازبینی شد', 'reviewed', false],
  ['approved', 'تأیید شد', 'approved', false],
  ['changes', 'نیاز به اصلاح', 'changes_requested', false],
  ['resubmitted', 'ارسال دوباره', 'resubmitted', false],
  ['scheduled', 'زمان‌بندی شد', 'scheduled', false],
  ['rescheduled', 'جابه‌جا شد', 'rescheduled', false],
  ['reapproval', 'تأیید دوباره', 'reapproval', false],
  ['published', 'منتشر شد', 'published', true],
  ['exported', 'خروجی دستی', 'exported', true],
];

async function one(pool: Pool, sql: string, values: unknown[]) {
  const id = (await pool.query<{ id: string }>(sql, values)).rows[0]?.id;
  if (!id) throw new Error('seed row not written');
  return String(id);
}

export async function ensureTenant(pool: Pool, tenant: string) {
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین') ON CONFLICT DO NOTHING",
    [tenant],
  );
}

async function seedBoard(pool: Pool, input: { tenant: string; team: string }) {
  const board = await one(
    pool,
    "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'content', 'محتوا', $2) RETURNING id",
    [input.tenant, input.team],
  );
  const columns: Record<string, string> = {};
  for (const [position, [key, name, outcome, terminal]] of COLUMNS.entries()) {
    columns[key] = await one(
      pool,
      `INSERT INTO task.board_column (board_id, key, name, position, bpm_outcome, is_terminal)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [board, key, name, position, outcome, terminal],
    );
  }
  return { id: board, columns };
}

export async function seedOrg(pool: Pool, tenant: string) {
  const unit = await one(
    pool,
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'بازاریابی و پشتیبانی') RETURNING id",
    [tenant],
  );
  const team =
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id';
  const contentTeam = await one(pool, team, [tenant, unit, 'محتوا']);
  const supportTeam = await one(pool, team, [tenant, unit, 'پشتیبانی']);
  const salesTeam = await one(pool, team, [tenant, unit, 'فروش']);
  const brand = await one(
    pool,
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, unit, 'برند لاوین'],
  );
  const board = await seedBoard(pool, { tenant, team: contentTeam });
  return { unit, contentTeam, supportTeam, salesTeam, brand, board };
}
export type Org = Awaited<ReturnType<typeof seedOrg>>;

/** Every BPMN definition of the repo, deployed without a tenant (as the starters expect). */
export async function deployProcesses() {
  const engine = flowableClient({
    baseUrl: String(process.env['FLOWABLE_REST_URL']),
    username: process.env['FLOWABLE_REST_USER'] ?? 'lavin-facade',
    password: String(process.env['FLOWABLE_REST_PASSWORD']),
  });
  const files = (await readdir('workflows/bpmns')).filter((name) => name.endsWith('.bpmn20.xml'));
  for (const file of files) {
    await engine.deploy(
      file.replace('.bpmn20.xml', ''),
      await readFile(`workflows/bpmns/${file}`, 'utf8'),
    );
  }
  return files.length;
}

export interface Person {
  id: string;
  user: RealmUser;
}

export async function seedPerson(
  pool: Pool,
  admin: string,
  input: { tenant: string; org: Org; role: string; key: string; teams: string[]; unit: boolean } & {
    /** A fixed sign-in (the runbook drills sign in again in later steps); random otherwise. */
    login?: { username: string; password: string };
  },
): Promise<Person> {
  const username = input.login?.username ?? `at12-${input.key}-${randomUUID().slice(0, 6)}`;
  const password = input.login?.password;
  const user = await createUser(admin, {
    username,
    tenant: input.tenant,
    ...(password ? { password } : {}),
  });
  const id = await one(
    pool,
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [input.tenant, user.subject, username, input.org.unit],
  );
  for (const team of input.teams) {
    await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [team, id]);
  }
  const bound = await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, $4::auth.scope_type, $5 FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [
      input.tenant,
      id,
      input.role,
      input.unit ? 'business_unit' : 'tenant',
      input.unit ? input.org.unit : null,
    ],
  );
  if (bound.rowCount !== 1) throw new Error(`role ${input.role} not seeded`);
  return { id, user };
}

const PROMPTS = {
  'ai.agent':
    'تو دستیار کارشناس پشتیبانی هستی. اگر کاربر خواست چیزی ثبت شود، ابزار مناسب را با عنوان کوتاه ' +
    'فارسی صدا بزن؛ وگرنه کوتاه و به فارسی پاسخ بده.',
  // The reply core EVAL's `local_chat` target asks (T-411).
  'ai.reply': 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.',
};

/** The agent and reply prompts, active (an ai_admin's approval, done before the cut, as in the AI
 * tests). */
export async function activatePrompts(pool: Pool, tenant: string) {
  for (const [key, body] of Object.entries(PROMPTS)) {
    await pool.query(
      `INSERT INTO aiml.prompt_version
         (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
       VALUES ($1, $2, 1, $3, 'chat', '{"max_tokens":200,"temperature":0}', 'active', $4, $5)`,
      [tenant, key, body, randomUUID(), randomUUID()],
    );
  }
}

const VERIFIED_TEXT = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };

export async function seedBaleAccount(pool: Pool, tenant: string) {
  const kek = await loadKek(String(process.env['LAVIN_KEK_FILE']));
  const name = `chnl.bale_at12_${randomUUID().slice(0, 8)}`;
  await storeSecret(pool, kek, { tenantId: tenant, name }, '123456789:at12-offline-bot-token');
  return one(
    pool,
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, credential_ref, capabilities, status)
     SELECT $1, 'bale', $2, 'بله فروشگاه', id, $3, 'active' FROM conf.secret_ref
      WHERE tenant_id = $1 AND name = $4 RETURNING id`,
    [tenant, `bale-at12-${randomUUID()}`, VERIFIED_TEXT, name],
  );
}

/** A Bale message from a customer, routed by the worker, then handed to the support agent. */
export async function seedConversation(
  pool: Pool,
  input: { tenant: string; team: string; assignee: string },
) {
  const account = { id: await seedBaleAccount(pool, input.tenant), tenantId: input.tenant };
  const externalId = `4242:${Date.now()}`;
  await storeInbound(
    pool,
    { ...account, provider: 'bale' },
    {
      chatId: '4242',
      externalId,
      senderId: '4242',
      text: 'سلام، سفارش من کی می‌رسد؟',
      attachments: [],
      date: Math.floor(Date.now() / 1000) - 60,
    },
  );
  const { rows } = await pool.query<{ id: string; conversation_id: string; event_id: string }>(
    `SELECT m.id, m.conversation_id, o.id AS event_id FROM chnl.message m
       JOIN evnt.outbox o ON o.event_type = 'message.received.v1' AND o.aggregate_id = m.id
      WHERE m.external_message_id = $1`,
    [externalId],
  );
  const stored = rows[0];
  if (!stored) throw new Error('inbound message not stored');
  await waitFor('inbox routing of the Bale message', async () => {
    const routed = await pool.query(
      "SELECT 1 FROM evnt.inbox WHERE consumer = 'inbox-router' AND event_id = $1",
      [stored.event_id],
    );
    return routed.rowCount ? true : undefined;
  });
  await pool.query('UPDATE chnl.conversation SET team_id = $2, assignee_id = $3 WHERE id = $1', [
    stored.conversation_id,
    input.team,
    input.assignee,
  ]);
  return stored.conversation_id;
}
