// KPI-09 chaos run (T-418): what the outages act on, next to the load world (load-seed.ts): an
// email account on the project's GreenMail (also the alert mail sender), the operations alert
// contact, the PBX connection to `asterisk-a` the CTI gateway logs in to, and the call-center board
// that missed and dropped calls go to. Written as the
// migrator, the way an admin's settings would be; the AMI secret comes from the run's environment.
import { randomUUID } from 'node:crypto';
import { ALERT_CONTACT_KEY, loadKek, NOTIFY_EMAIL_ACCOUNT, storeSecret } from '@lavin/settings';
import type pg from 'pg';

export const MAIL = {
  from: 'chaos@lavin.test',
  customer: 'customer@lavin.test',
  ops: 'ops@lavin.test',
};
/** GreenMail's password for the run's mailboxes (docker-compose.chaos.yml). */
const MAIL_PASSWORD = 'secret';
export const PBX_NAME = 'pbx-chaos';
const VERIFIED_TEXT = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };

export interface ChaosIds {
  emailAccount: string;
  baleAccount: string;
  pbx: string;
}

async function one(pool: pg.Pool, sql: string, values: unknown[]) {
  const { rows } = await pool.query<{ id: string }>(sql, values);
  const id = rows[0]?.id;
  if (!id) throw new Error('chaos seed: no row');
  return id;
}

async function setting(
  pool: pg.Pool,
  input: { tenant: string | null; key: string; value: unknown },
) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [input.key, input.tenant, JSON.stringify(input.value), randomUUID()],
  );
}

async function emailAccount(pool: pg.Pool, tenant: string) {
  const kek = await loadKek(String(process.env['LAVIN_KEK_FILE']));
  const server = (port: number) => ({
    host: 'greenmail',
    port,
    secure: false,
    user: MAIL.from,
    password: MAIL_PASSWORD,
  });
  const settings = { from: MAIL.from, smtp: server(3025), imap: server(3143) };
  await storeSecret(
    pool,
    kek,
    { tenantId: tenant, name: 'chnl.email_chaos' },
    JSON.stringify(settings),
  );
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.email_chaos_unsub' }, randomUUID());
  return one(
    pool,
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, mode, capabilities, status)
     SELECT $1, 'email', $2, 'ایمیل پشتیبانی', c.id, w.id, 'polling', $3, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $1 AND c.name = 'chnl.email_chaos'
        AND w.tenant_id = $1 AND w.name = 'chnl.email_chaos_unsub' RETURNING id`,
    [tenant, `email-chaos-${randomUUID()}`, VERIFIED_TEXT],
  );
}

async function pbxConnection(pool: pg.Pool, tenant: string) {
  const kek = await loadKek(String(process.env['LAVIN_KEK_FILE']));
  const secret = String(process.env['CTI_TEST_AMI_SECRET']);
  const credential = JSON.stringify({ username: 'lavin-events', secret });
  await storeSecret(pool, kek, { tenantId: tenant, name: 'cti.pbx_chaos_ami' }, credential);
  return one(
    pool,
    `INSERT INTO call.pbx_connection
       (tenant_id, name, host, port, tls, events_cred_ref, inbound_contexts, status)
     SELECT $1, $2, 'asterisk-a', 5038, false, id, '{from-trunk}', 'disconnected'
       FROM conf.secret_ref WHERE tenant_id = $1 AND name = 'cti.pbx_chaos_ami' RETURNING id`,
    [tenant, PBX_NAME],
  );
}

/** Missed and dropped calls become callback cards here (setting `cti.call_follow_up` default). */
async function callcenterBoard(pool: pg.Pool, tenant: string) {
  const board = await one(
    pool,
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'callcenter', 'مرکز تماس') RETURNING id",
    [tenant],
  );
  await pool.query(
    `INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'پیگیری', 0)`,
    [board],
  );
}

/** After the load world: its Bale account (the inbox conversations) is the one the outage hits. */
export async function seedChaos(pool: pg.Pool, tenant: string): Promise<ChaosIds> {
  await callcenterBoard(pool, tenant);
  const email = await emailAccount(pool, tenant);
  await setting(pool, { tenant, key: NOTIFY_EMAIL_ACCOUNT, value: email });
  await setting(pool, { tenant: null, key: ALERT_CONTACT_KEY, value: [MAIL.ops] });
  const bale = await one(
    pool,
    "SELECT id FROM chnl.account WHERE tenant_id = $1 AND provider = 'bale' AND status = 'active'",
    [tenant],
  );
  return { emailAccount: email, baleAccount: bale, pbx: await pbxConnection(pool, tenant) };
}
