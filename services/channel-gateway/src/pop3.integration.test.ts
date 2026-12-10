// @integration — T-354 on a migrated database and GreenMail (SMTP + POP3 + IMAP): a POP3 mailbox
// is read into chnl.message once — delete mode empties the server, keep mode leaves the mail and never
// reads it again; a replay after the UIDL record is lost stores nothing new (Message-ID index). The
// connection report lists every protocol step, and a wrong POP3 password fails at `pop3.auth`.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  GREENMAIL_PASSWORD,
  MIGRATIONS_DIR,
  startGreenMail,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type StartedGreenMail,
} from '@lavin/test-kit';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { pollMailbox, testConnection } from './index.ts';
import { createEmailAccount, greenMailServer } from './test-support/email.ts';

disableRyukOnWindows();
const DELETING = 'support@lavin.test';
const KEEPING = 'archive@lavin.test';
const CUSTOMER = 'customer@example.test';
const tenant = randomUUID();
const deleting = randomUUID();
const keeping = randomUUID();
const kek = kekFromBytes(randomBytes(32));
let database: LavinDatabase;
let pool: pg.Pool;
let mail: StartedGreenMail;

beforeAll(async () => {
  [database, mail] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([DELETING, KEEPING, CUSTOMER]),
  ]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 4 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'pop', 'POP')", [tenant]);
  const db = { pool, kek, mail };
  await createEmailAccount(db, {
    tenantId: tenant,
    accountId: deleting,
    alias: 'pop-delete',
    from: DELETING,
    pop3: { leave_on_server: false },
  });
  await createEmailAccount(db, {
    tenantId: tenant,
    accountId: keeping,
    alias: 'pop-keep',
    from: KEEPING,
    pop3: { leave_on_server: true },
  });
});

afterAll(async () => {
  await pool?.end();
  await Promise.all([database?.container.stop(), mail?.stop()]);
});

async function deliver(to: string, subject: string) {
  const smtp = nodemailer.createTransport({ host: mail.host, port: mail.smtpPort, secure: false });
  await smtp.sendMail({ from: CUSTOMER, to, subject, text: `متن ${subject}` });
  smtp.close();
}

async function stored(accountId: string) {
  const { rows } = await pool.query<{ subject: string; events: number }>(
    `SELECT m.subject, (SELECT count(*)::int FROM evnt.outbox o
                         WHERE o.aggregate_id = m.id AND o.event_type = 'message.received.v1') AS events
       FROM chnl.message m WHERE m.account_id = $1 ORDER BY m.subject`,
    [accountId],
  );
  return rows;
}

const uidls = async (accountId: string) =>
  (await pool.query('SELECT 1 FROM chnl.mail_uidl WHERE account_id = $1', [accountId])).rowCount;

describe('POP3 mailboxes (T-354)', () => {
  it('delete mode: each mail is stored once and removed from the server', async () => {
    await deliver(DELETING, 'درخواست الف');
    await deliver(DELETING, 'درخواست ب');
    expect(await pollMailbox(pool, kek, deleting)).toEqual({
      stored: 2,
      duplicates: 0,
      skipped: 0,
    });
    expect(await pollMailbox(pool, kek, deleting)).toEqual({
      stored: 0,
      duplicates: 0,
      skipped: 0,
    });
    expect(await stored(deleting)).toEqual([
      { subject: 'درخواست الف', events: 1 },
      { subject: 'درخواست ب', events: 1 },
    ]);
    expect(await mail.inbox(DELETING)).toEqual([]);
    expect(await uidls(deleting)).toBe(0); // forgotten once gone from the server
  });

  it('keep mode: mail stays on the server, is read once, and a replay adds nothing', async () => {
    await deliver(KEEPING, 'بایگانی');
    expect(await pollMailbox(pool, kek, keeping)).toEqual({ stored: 1, duplicates: 0, skipped: 0 });
    expect(await pollMailbox(pool, kek, keeping)).toEqual({ stored: 0, duplicates: 0, skipped: 0 });
    expect(await mail.inbox(KEEPING)).toHaveLength(1);
    expect(await uidls(keeping)).toBe(1);

    await pool.query('DELETE FROM chnl.mail_uidl WHERE account_id = $1', [keeping]);
    expect(await pollMailbox(pool, kek, keeping)).toEqual({ stored: 0, duplicates: 1, skipped: 0 });
    expect(await stored(keeping)).toEqual([{ subject: 'بایگانی', events: 1 }]);
    expect(await uidls(keeping)).toBe(1);
  });

  it('the connection report lists every step; a wrong POP3 password fails at pop3.auth', async () => {
    const settings = {
      from: KEEPING,
      smtp: greenMailServer(mail, KEEPING, mail.smtpPort),
      pop3: { ...greenMailServer(mail, KEEPING, mail.pop3Port), leave_on_server: true },
    };
    const passing = await testConnection({
      provider: 'email',
      credential: JSON.stringify(settings),
    });
    expect(passing.checks.map((check) => [check.name, check.ok])).toEqual([
      ['smtp.dns', true],
      ['smtp.connect', true],
      ['smtp.tls', true],
      ['smtp.auth', true],
      ['pop3.dns', true],
      ['pop3.connect', true],
      ['pop3.tls', true],
      ['pop3.auth', true],
      ['pop3.mailbox', true],
    ]);
    expect(passing.checks.find((check) => check.name === 'pop3.tls')?.detail).toBe('none');
    expect(passing.ok).toBe(true);
    expect(passing.capabilities['polling']?.verified_at).toBeTruthy();

    const wrong = { ...settings, pop3: { ...settings.pop3, password: 'not-the-password' } };
    const failing = await testConnection({ provider: 'email', credential: JSON.stringify(wrong) });
    expect(failing.checks.at(-1)).toMatchObject({ name: 'pop3.auth', ok: false });
    expect(JSON.stringify(failing)).not.toContain('not-the-password');
    expect(JSON.stringify(failing)).not.toContain(GREENMAIL_PASSWORD);
    expect(failing.ok).toBe(false);
    expect(failing.capabilities['polling']?.verified_at).toBeNull();
  });

  it('an IMAP account reports its mailbox step too', async () => {
    const settings = {
      from: KEEPING,
      smtp: greenMailServer(mail, KEEPING, mail.smtpPort),
      imap: greenMailServer(mail, KEEPING, mail.imapPort),
    };
    const result = await testConnection({
      provider: 'email',
      credential: JSON.stringify(settings),
    });
    expect(result.checks.map((check) => check.name).slice(4)).toEqual([
      'imap.dns',
      'imap.connect',
      'imap.tls',
      'imap.auth',
      'imap.mailbox',
    ]);
    expect(result.ok).toBe(true);
  });
});
