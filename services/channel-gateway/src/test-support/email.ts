// Helpers for the email integration test (T-112): a GreenMail-backed email account, reading a
// mailbox the way a recipient would, and the receipt history of one outbound message.
import { randomBytes } from 'node:crypto';
import { storeSecret, type Kek } from '@lavin/settings';
import { GREENMAIL_PASSWORD, type StartedGreenMail } from '@lavin/test-kit';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type pg from 'pg';

export interface TestEmailAccount {
  tenantId: string;
  accountId: string;
  alias: string;
  from: string;
  /** Inbound by POP3 instead of IMAP (T-354). */
  pop3?: { leave_on_server: boolean };
}

/** Capability matrix of an account whose text sending was verified (ADR-005 §Channel 6). */
export const VERIFIED_TEXT = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };

export const greenMailServer = (mail: StartedGreenMail, user: string, port: number) => ({
  host: mail.host,
  port,
  secure: false,
  user,
  password: GREENMAIL_PASSWORD,
});

/** Secrets (settings JSON + unsubscribe key) and an active `chnl.account` row. */
export async function createEmailAccount(
  db: { pool: pg.Pool; kek: Kek; mail: StartedGreenMail },
  account: TestEmailAccount,
) {
  const { pool, kek, mail } = db;
  const inbound = account.pop3
    ? { pop3: { ...greenMailServer(mail, account.from, mail.pop3Port), ...account.pop3 } }
    : { imap: greenMailServer(mail, account.from, mail.imapPort) };
  const settings = {
    from: account.from,
    smtp: greenMailServer(mail, account.from, mail.smtpPort),
    ...inbound,
  };
  const credential = { tenantId: account.tenantId, name: `chnl.email_${account.alias}` };
  const unsubscribe = { tenantId: account.tenantId, name: `chnl.email_${account.alias}_unsub` };
  await storeSecret(pool, kek, credential, JSON.stringify(settings));
  await storeSecret(pool, kek, unsubscribe, randomBytes(32).toString('base64url'));
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, mode, capabilities, status)
     SELECT $1, $2, 'email', $3, 'فروش', c.id, w.id, 'polling', $6, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = $4 AND w.tenant_id = $2 AND w.name = $5`,
    [
      account.accountId,
      account.tenantId,
      account.alias,
      credential.name,
      unsubscribe.name,
      JSON.stringify(VERIFIED_TEXT),
    ],
  );
}

/** Every mail in the address's INBOX, parsed. */
export async function readInbox(mail: StartedGreenMail, address: string): Promise<ParsedMail[]> {
  const client = new ImapFlow({
    host: mail.host,
    port: mail.imapPort,
    secure: false,
    auth: { user: address, pass: GREENMAIL_PASSWORD },
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  const sources: Buffer[] = [];
  try {
    for await (const message of client.fetch('1:*', { source: true }))
      if (message.source) sources.push(message.source);
  } catch {
    // empty mailbox: `1:*` matches nothing
  } finally {
    lock.release();
    await client.logout();
  }
  return Promise.all(sources.map((source) => simpleParser(source)));
}

/** Receipt statuses of the outbound message with this client_msg_id, oldest first. */
export async function receiptsOf(pool: pg.Pool, clientMsgId: string) {
  const { rows } = await pool.query<{ status: string }>(
    `SELECT r.status FROM chnl.delivery_receipt r JOIN chnl.message m ON m.id = r.message_id
      WHERE m.client_msg_id = $1 ORDER BY r.id`,
    [clientMsgId],
  );
  return rows.map((row) => row.status);
}
