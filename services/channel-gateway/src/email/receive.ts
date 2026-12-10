// Inbound email (ADR-005 §Channel 3): one poll of an account's inbound server. IMAP reads unseen INBOX
// mail and flags each \Seen after it is stored (`store.ts`), so a crash in between re-reads it and the
// unique index turns the second copy into a duplicate; external id fallback = uidvalidity:uid. POP3
// accounts poll through `pop3-receive.ts` (T-354).
import type { Kek } from '@lavin/settings';
import { ImapFlow, type FetchMessageObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { Pool } from 'pg';
import {
  EmailAccountError,
  loadEmailAccount,
  normalizeAddress,
  type EmailAccount,
  type MailServer,
} from './account.ts';
import { mailLogin, type MailLogin } from './oauth2.ts';
import { pollPop3 } from './pop3-receive.ts';
import { MAX_MAIL_BYTES, store, toInbound, type InboundMail, type PollResult } from './store.ts';

export { MAX_MAIL_BYTES, type PollResult } from './store.ts';

const IMAP_TIMEOUT_MS = 30_000;

/** An imapflow client for the server; the password or the OAuth2 token as its login. */
export function imapClient(server: MailServer, login: MailLogin) {
  const auth =
    'password' in login
      ? { user: login.user, pass: login.password }
      : { user: login.user, accessToken: login.accessToken };
  return new ImapFlow({
    host: server.host,
    port: server.port,
    secure: server.secure,
    auth,
    logger: false,
    connectionTimeout: IMAP_TIMEOUT_MS,
    greetingTimeout: IMAP_TIMEOUT_MS,
    socketTimeout: IMAP_TIMEOUT_MS,
  });
}

type Unseen = Pick<FetchMessageObject, 'uid' | 'size' | 'envelope'>;

/** Oversized mail is kept as a header-only message so nobody loses it; the body stays on the server. */
function fromEnvelope(unseen: Unseen, fallbackId: string): InboundMail | null {
  const from = unseen.envelope?.from?.[0]?.address;
  if (!from) return null;
  return {
    externalId: unseen.envelope?.messageId ?? fallbackId,
    from: normalizeAddress(from),
    subject: unseen.envelope?.subject ?? null,
    text: null,
    attachments: [],
    date: new Date(unseen.envelope?.date ?? Date.now()),
  };
}

async function read(client: ImapFlow, unseen: Unseen, uidValidity: bigint) {
  const fallbackId = `imap:${uidValidity}:${unseen.uid}`;
  if ((unseen.size ?? 0) > MAX_MAIL_BYTES) return fromEnvelope(unseen, fallbackId);
  const fetched = await client.fetchOne(String(unseen.uid), { source: true }, { uid: true });
  if (!fetched || !fetched.source) return null;
  return toInbound(await simpleParser(fetched.source), fallbackId);
}

async function pollImap(pool: Pool, account: EmailAccount, imap: MailServer) {
  const client = imapClient(imap, await mailLogin(account.settings, imap));
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    return await storeUnseen(pool, account, client);
  } finally {
    lock.release();
    await client.logout();
  }
}

/** One poll of the account's inbox: counts of stored, duplicate and skipped (no sender) mails. */
export async function pollMailbox(pool: Pool, kek: Kek, accountId: string): Promise<PollResult> {
  const account = await loadEmailAccount(pool, kek, { id: accountId });
  if (!account) throw new EmailAccountError('email account not found or not active');
  const { pop3, imap } = account.settings;
  if (pop3) return pollPop3(pool, account, pop3);
  if (imap) return pollImap(pool, account, imap);
  throw new EmailAccountError('email account has no inbound server');
}

async function storeUnseen(pool: Pool, account: EmailAccount, client: ImapFlow) {
  const result: PollResult = { stored: 0, duplicates: 0, skipped: 0 };
  const uidValidity = client.mailbox === false ? 0n : client.mailbox.uidValidity;
  const unseen: Unseen[] = [];
  // imapflow cannot run other commands while a fetch is streaming: collect first.
  const query = { uid: true, size: true, envelope: true } as const;
  for await (const message of client.fetch({ seen: false }, query, { uid: true }))
    unseen.push(message);
  for (const message of unseen) {
    const mail = await read(client, message, uidValidity);
    // No sender address: left unseen on the server for a person to look at.
    if (!mail) {
      result.skipped += 1;
      continue;
    }
    if (await store(pool, account, mail)) result.stored += 1;
    else result.duplicates += 1;
    await client.messageFlagsAdd(String(message.uid), ['\\Seen'], { uid: true });
  }
  return result;
}

/** One poll of every active email account (worker job, T-206). A failing mailbox does not stop the
 * others; the failures are thrown together at the end so the job reports them. */
export async function pollMailboxes(pool: Pool, kek: Kek): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM chnl.account
      WHERE provider = 'email' AND mode = 'polling' AND status = 'active' ORDER BY id`,
  );
  let stored = 0;
  const failed: string[] = [];
  for (const row of rows) {
    try {
      stored += (await pollMailbox(pool, kek, row.id)).stored;
    } catch {
      failed.push(row.id);
    }
  }
  if (failed.length) throw new Error(`mail poll failed for accounts ${failed.join(', ')}`);
  return stored;
}
