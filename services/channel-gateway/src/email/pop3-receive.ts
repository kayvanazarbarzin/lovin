// POP3 inbound (T-354): each poll lists the mailbox by UIDL and reads only messages whose UIDL is not
// in `chnl.mail_uidl` yet; storing a mail and recording its UIDL share one transaction (`store.ts`),
// so a message is fetched into the inbox once. "Delete" mode marks every recorded message DELE, which
// the server applies at QUIT; a QUIT that never came leaves them for the next poll to delete without
// reading. "Keep" mode leaves mail on the server. UIDLs no longer on the server are forgotten after a
// clean QUIT. A mail without a sender is neither recorded nor deleted: it stays for a person.
import { simpleParser } from 'mailparser';
import type { Pool } from 'pg';
import type { EmailAccount, EmailSettings } from './account.ts';
import { mailLogin } from './oauth2.ts';
import { openPop3, type Pop3Session } from './pop3-client.ts';
import { MAX_MAIL_BYTES, store, toInbound, type InboundMail, type PollResult } from './store.ts';

type Pop3Settings = NonNullable<EmailSettings['pop3']>;

async function knownUidls(pool: Pool, accountId: string, uidls: string[]) {
  const { rows } = await pool.query<{ uidl: string }>(
    'SELECT uidl FROM chnl.mail_uidl WHERE account_id = $1 AND uidl = ANY($2::text[])',
    [accountId, uidls],
  );
  return new Set(rows.map((row) => row.uidl));
}

async function forgetGone(pool: Pool, accountId: string, uidls: string[]) {
  await pool.query(
    'DELETE FROM chnl.mail_uidl WHERE account_id = $1 AND NOT (uidl = ANY($2::text[]))',
    [accountId, uidls],
  );
}

/** Oversized mail is kept from its headers only, so nobody loses it; the body stays on the server. */
async function readMail(
  session: Pop3Session,
  message: { number: number; size: number; uidl: string },
): Promise<InboundMail | null> {
  const fallbackId = `pop3:${message.uidl}`;
  if (message.size > MAX_MAIL_BYTES) {
    const headers = toInbound(
      await simpleParser(await session.headers(message.number)),
      fallbackId,
    );
    return headers && { ...headers, text: null, attachments: [] };
  }
  const source = await session.retrieve(message.number, MAX_MAIL_BYTES + 64 * 1024);
  return toInbound(await simpleParser(source), fallbackId);
}

async function storeNew(
  pool: Pool,
  account: EmailAccount,
  session: Pop3Session,
  pop3: Pop3Settings,
): Promise<{ result: PollResult; uidls: string[] }> {
  const ids = await session.uidl();
  const sizes = await session.list();
  const uidls = [...ids.values()];
  const known = await knownUidls(pool, account.id, uidls);
  const result: PollResult = { stored: 0, duplicates: 0, skipped: 0 };
  for (const [number, uidl] of ids) {
    if (!known.has(uidl)) {
      const mail = await readMail(session, { number, size: sizes.get(number) ?? 0, uidl });
      if (!mail) {
        result.skipped += 1;
        continue;
      }
      if (await store(pool, account, mail, uidl)) result.stored += 1;
      else result.duplicates += 1;
    }
    if (!pop3.leave_on_server) await session.remove(number);
  }
  return { result, uidls };
}

/** One poll of a POP3 mailbox: counts of stored, duplicate and skipped (no sender) mails. */
export async function pollPop3(
  pool: Pool,
  account: EmailAccount,
  pop3: Pop3Settings,
): Promise<PollResult> {
  const login = await mailLogin(account.settings, pop3);
  const session = await openPop3(pop3);
  try {
    await session.login(login);
    const { result, uidls } = await storeNew(pool, account, session, pop3);
    await session.quit();
    await forgetGone(pool, account.id, uidls);
    return result;
  } finally {
    session.close();
  }
}
