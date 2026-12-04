// Helpers for the notification integration test (T-122): a fake Bale Bot API that can be switched
// down, the tenant with supervisors and sending accounts, and the active notify settings.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import {
  CATALOG,
  NOTIFY_BALE_ACCOUNT,
  NOTIFY_EMAIL_ACCOUNT,
  storeSecret,
  syncDefinitions,
  type Kek,
} from '@lavin/settings';
import {
  GREENMAIL_PASSWORD,
  MIGRATIONS_DIR,
  withClient,
  type StartedGreenMail,
} from '@lavin/test-kit';
import type pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

/** Sending accounts need a verified `text` capability (ADR-005 §Channel 6). */
const VERIFIED_TEXT = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };

export const SUPERVISORS = 'lavin-support-supervisors';
export const BALE_TOKEN = 'test-bot-token';

export interface FakeBale {
  url: string;
  down: boolean;
  calls: { chatId: string; text: string; ok: boolean }[];
  close(): Promise<void>;
}

/** Bot API `sendMessage` that answers 429 while `down` is true; `getMe` (health job) always works
 * and is not counted. */
export async function startFakeBale(): Promise<FakeBale> {
  const fake = { down: true, calls: [] as FakeBale['calls'] };
  let nextId = 1;
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      if (request.url === `/bot${BALE_TOKEN}/getMe`) {
        response.end(JSON.stringify({ ok: true, result: { id: 1 } }));
        return;
      }
      const params = JSON.parse(body || '{}') as { chat_id?: string; text?: string };
      const known = request.url === `/bot${BALE_TOKEN}/sendMessage`;
      const ok = known && !fake.down;
      fake.calls.push({ chatId: String(params.chat_id), text: String(params.text), ok });
      response.end(
        JSON.stringify(
          ok
            ? { ok: true, result: { message_id: nextId++ } }
            : { ok: false, error_code: 429, description: 'Too Many Requests' },
        ),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return Object.assign(fake, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  });
}

export interface Seeded {
  tenant: string;
  emailAccount: string;
  baleAccount: string;
  /** Supervisor with Bale on (chat 1001). */
  first: { id: string; email: string };
  /** Supervisor with defaults (in-app + email). */
  second: { id: string; email: string };
  outsider: string;
}

export async function migrateAndSeedMatrix(migrator: pg.ClientConfig) {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
}

async function profile(pool: pg.Pool, tenant: string, input: { email: string; groups: string[] }) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, email, source,
       directory_groups) VALUES ($1, $2, $3, $3, $4, 'local', $5) RETURNING id`,
    [tenant, randomUUID(), input.email.split('@')[0], input.email, input.groups],
  );
  return rows[0]?.id ?? '';
}

async function activate(pool: pg.Pool, tenant: string, key: string, value: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [key, tenant, JSON.stringify(value), randomUUID()],
  );
}

/** Email account on GreenMail: settings JSON + unsubscribe key secrets (as in T-112). */
async function createGreenMailAccount(
  db: { pool: pg.Pool; kek: Kek; mail: StartedGreenMail },
  input: { tenant: string; id: string; from: string },
) {
  const { pool, kek, mail } = db;
  const server = (port: number) => ({
    host: mail.host,
    port,
    secure: false,
    user: input.from,
    password: GREENMAIL_PASSWORD,
  });
  const settings = { from: input.from, smtp: server(mail.smtpPort), imap: server(mail.imapPort) };
  await storeSecret(
    pool,
    kek,
    { tenantId: input.tenant, name: 'chnl.email_notify' },
    JSON.stringify(settings),
  );
  await storeSecret(
    pool,
    kek,
    { tenantId: input.tenant, name: 'chnl.email_notify_unsub' },
    randomUUID(),
  );
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, mode, capabilities, status)
     SELECT $1, $2, 'email', $3, 'اعلان', c.id, w.id, 'polling', $4, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = 'chnl.email_notify'
        AND w.tenant_id = $2 AND w.name = 'chnl.email_notify_unsub'`,
    [input.id, input.tenant, `email-${randomUUID()}`, VERIFIED_TEXT],
  );
}

/** Active email (GreenMail) and Bale (fake API) accounts, set as the tenant's notify senders. */
async function sendingAccounts(
  db: { pool: pg.Pool; kek: Kek; mail: StartedGreenMail },
  input: { tenant: string; from: string },
) {
  const { pool, kek } = db;
  const { tenant } = input;
  const emailAccount = randomUUID();
  await createGreenMailAccount(db, { tenant, id: emailAccount, from: input.from });
  const baleAccount = randomUUID();
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.bale_notify' }, BALE_TOKEN);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       capabilities, status)
     SELECT $1, $2, 'bale', $3, 'اعلان', id, $4, 'active' FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.bale_notify'`,
    [baleAccount, tenant, `bale-${randomUUID()}`, VERIFIED_TEXT],
  );
  await activate(pool, tenant, NOTIFY_EMAIL_ACCOUNT, emailAccount);
  await activate(pool, tenant, NOTIFY_BALE_ACCOUNT, baleAccount);
  return { emailAccount, baleAccount };
}

export async function seedTenant(
  db: { pool: pg.Pool; kek: Kek; mail: StartedGreenMail },
  addresses: { from: string; first: string; second: string },
): Promise<Seeded> {
  const { pool } = db;
  const tenant = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'notify', 'اعلان')", [
    tenant,
  ]);
  await syncDefinitions(pool, CATALOG);
  const accounts = await sendingAccounts(db, { tenant, from: addresses.from });
  const first = await profile(pool, tenant, { email: addresses.first, groups: [SUPERVISORS] });
  const second = await profile(pool, tenant, { email: addresses.second, groups: [SUPERVISORS] });
  const outsider = await profile(pool, tenant, {
    email: 'agent@lavin.test',
    groups: ['lavin-support'],
  });
  await pool.query(
    `INSERT INTO chnl.notification_preference (tenant_id, user_id, channel, enabled, address)
     VALUES ($1, $2, 'bale', true, '1001')`,
    [tenant, first],
  );
  return {
    tenant,
    ...accounts,
    first: { id: first, email: addresses.first },
    second: { id: second, email: addresses.second },
    outsider,
  };
}
