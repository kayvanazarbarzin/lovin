// Rubika polling mode (ADR-005 §Channel 2): for each active Rubika account in `polling` mode, one
// getUpdates call from the saved cursor; every NewMessage goes through the same `storeInbound` as the
// webhook (same rows, same dedupe), then the cursor moves on. The cursor is saved only after the batch
// is stored, so a crash re-reads the batch and the unique external id drops the repeats.
import type { Pool } from 'pg';
import { BotAccountError, loadBotAccount, type BotSendDeps } from '../bot-send.ts';
import { storeInbound } from '../inbound.ts';
import { rubikaApi, RubikaApiError } from './api.ts';
import { fromRubikaUpdate } from './inbound.ts';

interface PollRow {
  id: string;
  tenant_id: string;
  poll_offset: string | null;
}

async function saveOffset(pool: Pool, accountId: string, offset: string) {
  await pool.query('UPDATE chnl.account SET poll_offset = $2 WHERE id = $1', [accountId, offset]);
}

async function pollAccount(deps: BotSendDeps, row: PollRow): Promise<number> {
  const account = await loadBotAccount(deps, { accountId: row.id, provider: 'rubika' });
  const batch = await rubikaApi(account.options).getUpdates(row.poll_offset);
  const target = { id: row.id, tenantId: row.tenant_id, provider: 'rubika' as const };
  let stored = 0;
  for (const update of batch.updates) {
    const message = fromRubikaUpdate(update);
    if (message && (await storeInbound(deps.pool, target, message)).stored) stored += 1;
  }
  if (batch.next_offset_id && batch.next_offset_id !== row.poll_offset)
    await saveOffset(deps.pool, row.id, batch.next_offset_id);
  return stored;
}

/** One pass over polling Rubika accounts; returns how many new messages were stored. An account
 * whose API call fails is skipped this round (the health job reports it). */
export async function pollRubika(deps: BotSendDeps): Promise<number> {
  const { rows } = await deps.pool.query<PollRow>(
    `SELECT id, tenant_id, poll_offset FROM chnl.account
      WHERE provider = 'rubika' AND mode = 'polling' AND status = 'active' ORDER BY id`,
  );
  let stored = 0;
  for (const row of rows) {
    try {
      stored += await pollAccount(deps, row);
    } catch (error) {
      if (!(error instanceof RubikaApiError || error instanceof BotAccountError)) throw error;
    }
  }
  return stored;
}
