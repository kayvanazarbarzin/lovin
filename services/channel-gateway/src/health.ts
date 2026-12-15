// Channel health (PRD §8.1 `health()` + `channel.health.changed`): every active account with a driver
// is checked through its connector; the result goes to `chnl.account.health`, and a change of state
// writes `channel.health.changed.v1` in the same transaction. A broken secret counts as `down`.
// Plugin accounts (T-548) are checked only while their plugin is enabled for the tenant and declares
// a channel adapter. Each pass gives every plugin it reached one verdict for the plugin's own circuit
// breaker: passed when the plugin answered up for any of its accounts, else failed. A fault on
// Lavin's side (secret missing, settings invalid) never reaches the plugin, so it is not counted.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { BotAccountError, loadBotAccount, type SendProvider } from './bot-send.ts';
import type { ChannelConnector, Health } from './connector.ts';
import { loadEmailAccount } from './email/account.ts';
import { emailConnector, type MailSender } from './email/connector.ts';
import type { PluginAccountDeps } from './plugin/account.ts';
import type { BreakerTarget, ChannelThrottle } from './throttle.ts';

export const HEALTH_CHANGED_EVENT = 'channel.health.changed.v1';

export interface HealthDeps extends PluginAccountDeps {
  pool: Pool;
  kek: Kek;
  /** Breaker of plugin channels (T-548); without Valkey there is none. */
  throttle?: ChannelThrottle | undefined;
  /** Bot API base URL per provider; default the public API. */
  baseUrls?: Partial<Record<SendProvider, string>>;
  sender?: MailSender;
  /** `host:port` entries an admin-defined SMS panel may reach on http or private addresses. */
  internalHosts?: readonly string[] | undefined;
}

interface AccountRow {
  id: string;
  tenant_id: string;
  provider: SendProvider | 'email';
  health: string;
}

interface Loaded {
  connector: ChannelConnector;
  pluginId?: string | undefined;
}

async function connectorFor(deps: HealthDeps, row: AccountRow): Promise<Loaded | null> {
  if (row.provider === 'email') {
    const account = await loadEmailAccount(deps.pool, deps.kek, { id: row.id });
    return account ? { connector: emailConnector(account, deps.sender) } : null;
  }
  try {
    return await loadBotAccount(deps, { accountId: row.id, provider: row.provider });
  } catch (error) {
    if (error instanceof BotAccountError) return null;
    throw error;
  }
}

/** The check's result; `pluginId` only when the check reached that plugin. */
async function probe(
  deps: HealthDeps,
  row: AccountRow,
): Promise<{ health: Health; pluginId?: string | undefined }> {
  try {
    const loaded = await connectorFor(deps, row);
    if (!loaded) return { health: { up: false, detail: 'credential missing' } };
    return { health: await loaded.connector.health(), pluginId: loaded.pluginId };
  } catch {
    // Account loading errors can echo secret content, so only a fixed text is kept.
    return { health: { up: false, detail: 'account settings invalid' } };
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

type Verdicts = Map<string, BreakerTarget & { up: boolean }>;

/** Up wins: one account the plugin serves well shows the plugin itself works. */
function note(verdicts: Verdicts, target: BreakerTarget, up: boolean) {
  const key = `${target.tenantId}:${target.scope}`;
  verdicts.set(key, { ...target, up: up || (verdicts.get(key)?.up ?? false) });
}

async function report(throttle: ChannelThrottle | undefined, verdicts: Verdicts) {
  if (!throttle) return;
  for (const { up, ...target } of verdicts.values())
    await (up ? throttle.healthPassed(target) : throttle.healthFailed(target));
}

/** One pass over all active accounts that have a driver; returns how many were checked. */
export async function checkChannelHealth(deps: HealthDeps): Promise<number> {
  const { rows } = await deps.pool.query<AccountRow>(
    `SELECT a.id, a.tenant_id, a.provider, a.health FROM chnl.account a
      WHERE a.status = 'active'
        AND (a.provider IN ('bale', 'telegram', 'rubika', 'email', 'kavenegar', 'sms_http')
          OR a.provider = 'plugin' AND EXISTS (
            SELECT 1 FROM conf.plugin_tenant pt JOIN conf.plugin p ON p.id = pt.plugin_id
             WHERE pt.plugin_id = a.plugin_id AND pt.tenant_id = a.tenant_id AND pt.enabled
               AND p.manifest->'adapters' ? 'channel'))
      ORDER BY a.id`,
  );
  const verdicts: Verdicts = new Map();
  for (const row of rows) {
    const { health, pluginId } = await probe(deps, row);
    await record(deps.pool, row, health);
    if (pluginId)
      note(verdicts, { tenantId: row.tenant_id, provider: 'plugin', scope: pluginId }, health.up);
  }
  await report(deps.throttle, verdicts);
  return rows.length;
}
