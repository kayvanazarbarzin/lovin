// Channel health (PRD §8.1 `health()` + `channel.health.changed`): every active account with a driver
// is checked through its connector; the result goes to `chnl.account.health`, and a change of state
// writes `channel.health.changed.v1` in the same transaction. A broken secret counts as `down`.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { baleConnector } from './bale-connector.ts';
import type { ChannelConnector, Health } from './connector.ts';
import { loadEmailAccount } from './email/account.ts';
import { emailConnector, type MailSender } from './email/connector.ts';

export const HEALTH_CHANGED_EVENT = 'channel.health.changed.v1';

export interface HealthDeps {
  pool: Pool;
  kek: Kek;
  /** Bale Bot API base URL; default tapi.bale.ai. */
  baleBaseUrl?: string;
  sender?: MailSender;
}

interface AccountRow {
  id: string;
  tenant_id: string;
  provider: 'bale' | 'email';
  health: string;
  credential_name: string | null;
}

async function connectorFor(deps: HealthDeps, row: AccountRow): Promise<ChannelConnector | null> {
  if (row.provider === 'email') {
    const account = await loadEmailAccount(deps.pool, deps.kek, { id: row.id });
    return account ? emailConnector(account, deps.sender) : null;
  }
  if (!row.credential_name) return null;
  const token = await readSecret(deps.pool, deps.kek, {
    tenantId: row.tenant_id,
    name: row.credential_name,
  });
  if (!token) return null;
  return baleConnector({ token, ...(deps.baleBaseUrl ? { baseUrl: deps.baleBaseUrl } : {}) });
}

async function probe(deps: HealthDeps, row: AccountRow): Promise<Health> {
  try {
    const connector = await connectorFor(deps, row);
    return connector ? await connector.health() : { up: false, detail: 'credential missing' };
  } catch {
    // Account loading errors can echo secret content, so only a fixed text is kept.
    return { up: false, detail: 'account settings invalid' };
  }
}

function changed(row: AccountRow, health: 'up' | 'down') {
  return createEvent({
    tenant_id: row.tenant_id,
    event_type: HEALTH_CHANGED_EVENT,
    schema_version: 1,
    aggregate_type: 'channel_account',
    aggregate_id: row.id,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'channel-gateway' },
    payload: { account_id: row.id, provider: row.provider, previous: row.health, health },
  });
}

async function record(pool: Pool, row: AccountRow, result: Health) {
  const health = result.up ? 'up' : 'down';
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    await tx.query(
      `UPDATE chnl.account SET health = $2, health_checked_at = now(), health_detail = $3
        WHERE id = $1`,
      [row.id, health, result.detail?.slice(0, 500) ?? null],
    );
    if (row.health !== health) await writeOutbox(tx, changed(row, health));
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

/** One pass over all active accounts that have a driver; returns how many were checked. */
export async function checkChannelHealth(deps: HealthDeps): Promise<number> {
  const { rows } = await deps.pool.query<AccountRow>(
    `SELECT a.id, a.tenant_id, a.provider, a.health, c.name AS credential_name
       FROM chnl.account a
       LEFT JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.status = 'active' AND a.provider IN ('bale', 'email')
      ORDER BY a.id`,
  );
  for (const row of rows) await record(deps.pool, row, await probe(deps, row));
  return rows.length;
}
