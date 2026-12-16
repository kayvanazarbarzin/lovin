// The worker's pull of ad platform figures (T-508, MKT-008): every enabled connector of a tenant
// with `feature.marketing.ads` on is pulled at most every 6 hours — one request for its day range
// (`pullRange`), rows mapped to the account's ad sets (rows of unknown ad sets are skipped and
// counted) and saved with label `api` in one transaction, which replaces a figure only when it
// differs (a repeated pull changes nothing). A failure keeps the stored figures, marks the
// connector down with a short code and waits 15 minutes × 2^(failures − 1), at most a day. The
// request runs through the SMS panel's guarded client: https to public addresses only (operator's
// LAVIN_INTERNAL_HOSTS excepted), no redirects, 10 s, 64 KiB, errors without URL or secrets.
import { randomUUID } from 'node:crypto';
import { panelRequest, SmsPanelError } from '@lavin/channel-gateway';
import { isFeatureEnabled, type AdsHttpDefinition, type Kek } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import {
  AdAnswerError,
  localDay,
  pullRange,
  rangeValues,
  readAnswer,
  type DayRange,
} from './ad-answer.ts';
import { storedDefinition } from './ad-connector.ts';
import { saveFigures, type Figure } from './ad-metrics.ts';
import { FEATURE } from './ads.ts';

const PULL_EVERY = '6 hours';
const FIRST_RETRY_MS = 15 * 60_000;
const MAX_RETRY_MS = 86_400_000;
const BATCH = 20;
const RUN = 'ad-connector-pull';

export interface AdPullDeps {
  pool: Pool;
  kek: Kek;
  internalHosts?: readonly string[] | undefined;
  now?: () => Date;
}

interface DueConnector {
  account_id: string;
  tenant_id: string;
  platform: string;
  external_id: string;
  currency: string;
  timezone: string;
  synced_through: string | null;
  failures: number;
}

export const retryDelayMs = (failures: number) =>
  Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);

/** What a pull read: rows for known ad sets and how many rows named an unknown one. */
export interface PullResult {
  range: DayRange;
  figures: Figure[];
  unknown: number;
}

/** Fetches and maps one account's figures; throws an error whose message is a short code. */
export async function fetchFigures(
  deps: AdPullDeps & { db: Pool | PoolClient },
  input: { connector: DueConnector; definition: AdsHttpDefinition; today: string },
): Promise<PullResult> {
  const { connector, definition } = input;
  const range = pullRange({
    today: input.today,
    syncedThrough: connector.synced_through,
    lookbackDays: definition.lookback_days,
  });
  const secrets = Object.entries(definition.secrets).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  const values = { ...rangeValues(range, connector.external_id), ...Object.fromEntries(secrets) };
  const answer = await panelRequest(
    'pull',
    { request: definition.request, values },
    { internalHosts: deps.internalHosts },
  );
  const rows = readAnswer(answer, definition);
  const { rows: sets } = await deps.db.query<{ id: string; external_id: string }>(
    'SELECT id, external_id FROM mktg.ad_set WHERE ad_account_id = $1',
    [connector.account_id],
  );
  const known = new Map(sets.map((set) => [set.external_id, set.id]));
  const source = connector.platform === 'other' ? 'api' : `api:${connector.platform}`;
  const figures: Figure[] = [];
  let unknown = 0;
  for (const row of rows) {
    if (row.day < range.from || row.day > range.to) continue;
    if (row.currency && row.currency !== connector.currency)
      throw new AdAnswerError('currency_mismatch');
    const adSetId = known.get(row.externalId);
    if (adSetId) figures.push({ ...row, adSetId, label: 'api', source });
    else unknown += 1;
  }
  return { range, figures, unknown };
}

/** A short, secret-free code for a failed pull. */
export function failureCode(error: unknown): string {
  if (error instanceof AdAnswerError) return error.message.slice(0, 200);
  if (error instanceof SmsPanelError)
    return (error.message.split(' failed: ')[1] ?? 'failed').replace(/\s+/g, '_').slice(0, 200);
  return 'failed';
}

const CONNECTOR = `SELECT a.id AS account_id, a.tenant_id, a.platform, a.external_id, a.currency,
    t.timezone, to_char(c.synced_through, 'YYYY-MM-DD') AS synced_through, c.failures
  FROM mktg.ad_connector c JOIN mktg.ad_account a ON a.id = c.ad_account_id
  JOIN orgs.tenant t ON t.id = a.tenant_id`;

async function dueConnectors(pool: Pool, now: Date) {
  const { rows } = await pool.query<DueConnector>(
    `${CONNECTOR} WHERE c.enabled AND (c.retry_at IS NULL OR c.retry_at <= $1)
        AND (c.pulled_at IS NULL OR c.pulled_at <= $1::timestamptz - $2::interval)
      ORDER BY c.pulled_at NULLS FIRST, a.id`,
    [now, PULL_EVERY],
  );
  return rows;
}

async function recordSuccess(
  tx: PoolClient,
  connector: DueConnector,
  input: { result: PullResult; now: Date },
) {
  const { result } = input;
  const changed = await saveFigures(
    tx,
    { tenantId: connector.tenant_id, userId: null },
    { figures: result.figures, importId: null },
  );
  const detail = result.unknown ? `unknown_ad_sets:${result.unknown}` : null;
  await tx.query(
    `UPDATE mktg.ad_connector SET health = 'up', health_detail = $2, checked_at = $4,
       pulled_at = $4, synced_through = $3, failures = 0, retry_at = NULL
     WHERE ad_account_id = $1`,
    [connector.account_id, detail, result.range.to, input.now],
  );
  if (!changed) return;
  await writeAudit(tx, {
    tenant_id: connector.tenant_id,
    actor_type: 'system',
    actor_id: RUN,
    action: 'marketing.ad_metric.pull',
    entity_type: 'marketing.ad_account',
    entity_id: connector.account_id,
    changes: { ...result.range, rows: result.figures.length, changed, unknown: result.unknown },
    outcome: 'success',
    correlation_id: randomUUID(),
  });
}

async function recordFailure(
  pool: Pool,
  connector: DueConnector,
  input: { code: string; now: Date },
) {
  const failures = connector.failures + 1;
  const retryAt = new Date(input.now.getTime() + retryDelayMs(failures));
  await pool.query(
    `UPDATE mktg.ad_connector SET health = 'down', health_detail = $2, checked_at = $5,
       failures = $3, retry_at = $4 WHERE ad_account_id = $1`,
    [connector.account_id, input.code, failures, retryAt, input.now],
  );
}

async function pullOne(deps: AdPullDeps, connector: DueConnector, now: Date) {
  const account = { tenantId: connector.tenant_id, id: connector.account_id };
  const definition = await storedDefinition(deps.pool, deps.kek, account);
  if (!definition) return recordFailure(deps.pool, connector, { code: 'definition_missing', now });
  try {
    const today = localDay(now, connector.timezone);
    const result = await fetchFigures({ ...deps, db: deps.pool }, { connector, definition, today });
    await transaction(deps.pool, (tx) => recordSuccess(tx, connector, { result, now }));
  } catch (error) {
    await recordFailure(deps.pool, connector, { code: failureCode(error), now });
  }
}

/** Pulls the due connectors (at most a batch per pass); returns how many were tried. */
export async function pullAdConnectors(deps: AdPullDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const enabled = new Map<string, boolean>();
  let tried = 0;
  for (const connector of await dueConnectors(deps.pool, now)) {
    if (tried === BATCH) break;
    const tenant = connector.tenant_id;
    if (!enabled.has(tenant))
      enabled.set(tenant, await isFeatureEnabled(deps.pool, tenant, FEATURE));
    if (!enabled.get(tenant)) continue;
    await pullOne(deps, connector, now);
    tried += 1;
  }
  return tried;
}

export type TestResult =
  | { ok: true; from: string; to: string; rows: number; unknown: number }
  | { ok: false; detail: string };

/** One pull of a saved connector without saving anything (the admin's test); enabled or not. */
export async function testConnector(deps: AdPullDeps, accountId: string): Promise<TestResult> {
  const { rows } = await deps.pool.query<DueConnector>(`${CONNECTOR} WHERE a.id = $1`, [accountId]);
  const connector = rows[0];
  const definition = connector
    ? await storedDefinition(deps.pool, deps.kek, { tenantId: connector.tenant_id, id: accountId })
    : null;
  if (!connector || !definition) return { ok: false, detail: 'definition_missing' };
  try {
    const today = localDay(deps.now?.() ?? new Date(), connector.timezone);
    const result = await fetchFigures({ ...deps, db: deps.pool }, { connector, definition, today });
    const { range, figures, unknown } = result;
    return { ok: true, ...range, rows: figures.length, unknown };
  } catch (error) {
    return { ok: false, detail: failureCode(error) };
  }
}
