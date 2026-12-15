// Kavenegar inbound (T-531): each pass reads the line's unread SMS and stores every one through the
// same `storeInbound` as other channels (one row and one `message.received.v1` per message id, also
// when two passes race). Kavenegar marks what it returns as read, so a pass that died between
// fetching and storing would lose that batch: `poll_offset = 'fetching'` is set before the fetch and
// cleared after the batch is stored, and a pass that finds it set first re-reads the line's read
// inbox of the last two days (Kavenegar's window); the unique message id drops the repeats.
import type { Pool } from 'pg';
import type { BotSendDeps } from '../bot-send.ts';
import { storeInbound, type ChannelAccount } from '../inbound.ts';
import { INBOX_PAGE, KavenegarApiError, type InboxEntry } from './api.ts';
import { loadKavenegarAccount, type KavenegarAccount } from './account.ts';
import { fromInboxEntry } from './connector.ts';

export const FETCHING = 'fetching';
/** Unread calls per pass; each returns up to 200 messages and marks them read. */
const MAX_UNREAD_CALLS = 5;
/** Read pages after a broken pass: 4,000 messages of the last two days. */
const MAX_READ_PAGES = 20;

interface PollRow {
  id: string;
  tenant_id: string;
  poll_offset: string | null;
}

async function mark(pool: Pool, accountId: string, value: string | null) {
  await pool.query('UPDATE chnl.account SET poll_offset = $2 WHERE id = $1', [accountId, value]);
}

async function storeAll(pool: Pool, target: ChannelAccount, entries: InboxEntry[]) {
  let stored = 0;
  for (const entry of entries)
    if ((await storeInbound(pool, target, fromInboxEntry(entry))).stored) stored += 1;
  return stored;
}

/** The read inbox, page by page, after a pass that may have lost a fetched batch. */
async function recover(pool: Pool, account: KavenegarAccount, target: ChannelAccount) {
  let stored = 0;
  for (let page = 1; page <= MAX_READ_PAGES; page += 1) {
    const entries = await account.api.read(account.line, page);
    stored += await storeAll(pool, target, entries);
    if (entries.length < INBOX_PAGE) break;
  }
  return stored;
}

async function pollAccount(deps: BotSendDeps, row: PollRow): Promise<number> {
  const baseUrl = deps.baseUrls?.kavenegar;
  const account = await loadKavenegarAccount({ pool: deps.pool, kek: deps.kek, baseUrl }, row.id);
  if (!account) return 0;
  const target = { id: row.id, tenantId: row.tenant_id, provider: 'kavenegar' as const };
  let stored = row.poll_offset === FETCHING ? await recover(deps.pool, account, target) : 0;
  await mark(deps.pool, row.id, FETCHING);
  for (let call = 0; call < MAX_UNREAD_CALLS; call += 1) {
    const entries = await account.api.unread(account.line);
    stored += await storeAll(deps.pool, target, entries);
    if (entries.length < INBOX_PAGE) break;
  }
  await mark(deps.pool, row.id, null);
  return stored;
}

/** One pass over active Kavenegar accounts; returns how many new messages were stored. An account
 * whose API call fails is skipped this round (the health job reports it). */
export async function pollKavenegar(deps: BotSendDeps): Promise<number> {
  const { rows } = await deps.pool.query<PollRow>(
    `SELECT id, tenant_id, poll_offset FROM chnl.account
      WHERE provider = 'kavenegar' AND status = 'active' ORDER BY id`,
  );
  let stored = 0;
  for (const row of rows) {
    try {
      stored += await pollAccount(deps, row);
    } catch (error) {
      if (!(error instanceof KavenegarApiError)) throw error;
    }
  }
  return stored;
}
