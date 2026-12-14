// Plugin event delivery (T-546), one worker step per due row of `evnt.plugin_delivery`. A step
// claims a row with a lease (attempts + 1, due again in LEASE if the worker dies mid-send), drops
// it when the plugin was disabled or unsubscribed meanwhile or may no longer see the record (the
// intake's check again, with the plugin's current Access), else posts it signed to the plugin's
// own proxy (`adapterBaseUrl`: derived from the installed id, never entered, so no SSRF surface).
// A 2xx is delivered; anything else is retried with backoff and dead after MAX_ATTEMPTS, and the
// plugin's other deliveries wait as long, so one dead plugin costs one timeout per pause, not one
// per queued event. A fault on Lavin's side (no signing key) gives the attempt back and fails the
// step, for the health check. Every write after the claim is fenced by the claimed attempt, so a
// step that outlived its lease never overwrites the outcome of the worker that took the row over.
import { backoffDelay } from '@lavin/events';
import { adapterBaseUrl, postEvent, type EventSigningKey } from '@lavin/http';
import { isPluginEventType } from '@lavin/contracts';
import type { Pool } from 'pg';
import { mayReceive, SUBSCRIBERS, type Subscriber } from './event-intake.ts';
import type { PluginEvent } from './event-scope.ts';

export const MAX_ATTEMPTS = 12;
const LEASE = '2 minutes';
const RETRY = { baseMs: 10_000, capMs: 60 * 60_000 };
const MIN_RETRY_MS = 5_000;

export interface PluginEventDeliveryDeps {
  pool: Pool;
  eventKey: (tenantId: string) => Promise<EventSigningKey>;
  /** The plugin's address; tests point it at a local server. */
  baseUrl?: (pluginId: string) => string;
}

interface Claimed {
  id: string;
  tenant_id: string;
  plugin_id: string;
  event_id: string;
  event_type: string;
  body: unknown;
  attempts: number;
}

async function claim(pool: Pool): Promise<Claimed | undefined> {
  const { rows } = await pool.query<Claimed>(
    `UPDATE evnt.plugin_delivery SET attempts = attempts + 1, next_attempt_at = now() + $1::interval
      WHERE id = (SELECT id FROM evnt.plugin_delivery
                   WHERE status = 'pending' AND next_attempt_at <= now()
                   ORDER BY next_attempt_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, tenant_id::text, plugin_id, event_id::text, event_type, body, attempts`,
    [LEASE],
  );
  return rows[0];
}

/** The plugin, when it may still receive the row's event now; else null. */
async function receiver(pool: Pool, row: Claimed): Promise<Subscriber | null> {
  const type = row.event_type;
  const { rows } = await pool.query<Subscriber>(`${SUBSCRIBERS} AND t.plugin_id = $3`, [
    row.tenant_id,
    type,
    row.plugin_id,
  ]);
  const plugin = rows[0];
  if (!plugin || !isPluginEventType(type)) return null;
  const body = row.body as Pick<PluginEvent, 'aggregate_id' | 'payload'>;
  const event = { ...body, event_type: type, tenant_id: row.tenant_id };
  return (await mayReceive(pool, plugin, event)) ? plugin : null;
}

interface Outcome {
  status: number | null;
  error: string | null;
}

const FENCE = "id = $1 AND status = 'pending' AND attempts = $2";

const finish = (
  pool: Pool,
  row: Claimed,
  end: 'delivered' | 'dead' | 'dropped',
  outcome: Outcome,
) =>
  pool.query(
    `UPDATE evnt.plugin_delivery SET status = $3, last_status = $4, last_error = $5, finished_at = now()
      WHERE ${FENCE}`,
    [row.id, row.attempts, end, outcome.status, outcome.error],
  );

async function retryLater(pool: Pool, row: Claimed, outcome: Outcome) {
  const seconds = Math.max(MIN_RETRY_MS, backoffDelay(row.attempts, RETRY)) / 1000;
  if (row.attempts >= MAX_ATTEMPTS) await finish(pool, row, 'dead', outcome);
  else
    await pool.query(
      `UPDATE evnt.plugin_delivery SET last_status = $3, last_error = $4,
              next_attempt_at = now() + make_interval(secs => $5) WHERE ${FENCE}`,
      [row.id, row.attempts, outcome.status, outcome.error, seconds],
    );
  await pool.query(
    `UPDATE evnt.plugin_delivery SET next_attempt_at = greatest(next_attempt_at, now() + make_interval(secs => $3))
      WHERE tenant_id = $1 AND plugin_id = $2 AND status = 'pending'`,
    [row.tenant_id, row.plugin_id, seconds],
  );
}

function failure(error: unknown) {
  const cause =
    error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const name =
    typeof cause?.code === 'string' ? cause.code : error instanceof Error ? error.name : 'Error';
  return name.slice(0, 300);
}

async function send(deps: PluginEventDeliveryDeps, row: Claimed, plugin: Subscriber) {
  const key = await signingKey(deps, row);
  const baseUrl = (deps.baseUrl ?? adapterBaseUrl)(row.plugin_id);
  const delivery = { baseUrl, eventId: row.event_id, audience: plugin.client_id, key };
  try {
    const status = await postEvent({ ...delivery, body: JSON.stringify(row.body) });
    const ok = status >= 200 && status < 300;
    return { status, error: ok ? null : `HTTP ${status}` } satisfies Outcome;
  } catch (error) {
    return { status: null, error: failure(error) } satisfies Outcome;
  }
}

async function signingKey(deps: PluginEventDeliveryDeps, row: Claimed) {
  try {
    return await deps.eventKey(row.tenant_id);
  } catch (error) {
    await deps.pool.query(
      `UPDATE evnt.plugin_delivery SET attempts = attempts - 1, next_attempt_at = now() + interval '1 minute'
        WHERE ${FENCE}`,
      [row.id, row.attempts],
    );
    throw error;
  }
}

/** Handles one due delivery; resolves true when it found one (more may be waiting). */
export async function deliverPluginEvent(deps: PluginEventDeliveryDeps): Promise<boolean> {
  const row = await claim(deps.pool);
  if (!row) return false;
  const plugin = await receiver(deps.pool, row);
  if (!plugin) {
    await finish(deps.pool, row, 'dropped', { status: null, error: null });
    return true;
  }
  const outcome = await send(deps, row, plugin);
  if (outcome.error === null) await finish(deps.pool, row, 'delivered', outcome);
  else await retryLater(deps.pool, row, outcome);
  return true;
}
