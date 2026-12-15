// Inbound SMS of admin-defined panels that are polled (T-531): each pass reads the panel's inbox with
// the definition's request and stores every SMS through the same `storeInbound` as other channels
// (one row and one `message.received.v1` per message, also when two passes race). Items of another
// line are skipped. `{cursor}` = `poll_offset`, the largest numeric message id stored so far, so a
// panel that pages "after id" (IPPanel) moves on; panels without ids dedupe by sender, text and date.
// SMS dated more than a day before the active version was tested are the panel's history, not new
// messages: they are skipped, so activating an account never answers (or routes) old SMS. Later SMS
// are all kept, also after a long worker outage.
import type { SmsHttpDefinition } from '@lavin/settings';
import type { Pool } from 'pg';
import type { BotSendDeps } from '../bot-send.ts';
import { storeInbound, type InboundMessage } from '../inbound.ts';
import { definitionOf } from './account.ts';
import { baseValues, smsMessage } from './connector.ts';
import { panelRequest, SmsPanelError, type PanelCallOptions } from './request.ts';
import { textAt, unixSeconds, valueAt } from './template.ts';

export interface InboxRead {
  messages: InboundMessage[];
  cursor: string | null;
}

export interface InboxOptions extends PanelCallOptions {
  cursor: string | null;
  /** Unix seconds the active version was tested at; older SMS (less a day's grace) are skipped. */
  activeSince?: number | null | undefined;
}

const HISTORY_GRACE_S = 24 * 3600;

const lineDigits = (line: string) => line.replace(/\D/g, '').replace(/^(98|0)/, '');

function laterId(id: string | null, cursor: string | null) {
  if (!id || !/^\d{1,30}$/.test(id)) return cursor;
  return cursor && /^\d+$/.test(cursor) && BigInt(cursor) >= BigInt(id) ? cursor : id;
}

/** One read of the panel's inbox (nothing stored), oldest first, with the cursor after it. */
export async function readInbox(
  definition: SmsHttpDefinition,
  options: InboxOptions,
): Promise<InboxRead> {
  const inbound = definition.inbound;
  if (inbound.mode !== 'polling') return { messages: [], cursor: options.cursor };
  const values = { ...baseValues(definition), cursor: options.cursor ?? '0' };
  const answer = await panelRequest('inbox', { request: inbound.request, values }, options);
  const items = valueAt(answer, inbound.items);
  if (!Array.isArray(items)) throw new SmsPanelError('inbox failed: no items');
  const { fields } = inbound;
  const messages: InboundMessage[] = [];
  const oldest = options.activeSince ? options.activeSince - HISTORY_GRACE_S : 0;
  let cursor = options.cursor;
  for (const item of items) {
    const id = fields.id ? textAt(item, fields.id) : null;
    cursor = laterId(id, cursor); // also past another line's SMS, so the read moves on
    const to = fields.to ? textAt(item, fields.to) : null;
    if (to && lineDigits(to) !== lineDigits(definition.line)) continue;
    const date = unixSeconds(fields.date ? valueAt(item, fields.date) : undefined);
    const text = textAt(item, fields.text) ?? '';
    const message = smsMessage({ from: textAt(item, fields.from) ?? '', text, id, to, date }, date);
    if (message && message.date >= oldest) messages.push(message);
  }
  return { messages: messages.sort((a, b) => a.date - b.date), cursor };
}

interface PollRow {
  id: string;
  tenant_id: string;
  poll_offset: string | null;
  name: string;
  active_since: string | null;
}

async function pollAccount(deps: BotSendDeps, row: PollRow): Promise<number> {
  const definition = await definitionOf(deps, { tenantId: row.tenant_id, name: row.name });
  if (!definition) return 0;
  const read = await readInbox(definition, {
    internalHosts: deps.internalHosts,
    cursor: row.poll_offset,
    activeSince: row.active_since === null ? null : Number(row.active_since),
  });
  const target = { id: row.id, tenantId: row.tenant_id, provider: 'sms_http' as const };
  let stored = 0;
  for (const message of read.messages)
    if ((await storeInbound(deps.pool, target, message)).stored) stored += 1;
  if (read.cursor !== row.poll_offset) await saveCursor(deps.pool, row.id, read.cursor);
  return stored;
}

/** Moves the cursor forward only (two passes may finish in any order). */
async function saveCursor(pool: Pool, accountId: string, cursor: string | null) {
  await pool.query(
    `UPDATE chnl.account SET poll_offset = $2
      WHERE id = $1 AND (poll_offset IS NULL OR poll_offset !~ '^\\d+$'
                         OR poll_offset::numeric < $2::numeric)`,
    [accountId, cursor],
  );
}

/** One pass over active polled SMS panel accounts; returns how many new messages were stored. An
 * account whose panel call fails is skipped this round (the health job reports it). */
export async function pollSmsHttp(deps: BotSendDeps): Promise<number> {
  const { rows } = await deps.pool.query<PollRow>(
    `SELECT a.id, a.tenant_id, a.poll_offset, c.name,
            floor(extract(epoch FROM v.tested_at))::bigint::text AS active_since
       FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
       LEFT JOIN chnl.account_version v ON v.account_id = a.id AND v.state = 'active'
      WHERE a.provider = 'sms_http' AND a.status = 'active' AND a.mode = 'polling' ORDER BY a.id`,
  );
  let stored = 0;
  for (const row of rows) {
    try {
      stored += await pollAccount(deps, row);
    } catch (error) {
      if (!(error instanceof SmsPanelError)) throw error;
    }
  }
  return stored;
}
