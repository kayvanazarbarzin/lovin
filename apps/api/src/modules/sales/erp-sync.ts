// The worker's ERP sync (T-509, SALE-011): the tenant's connector, while enabled and with
// `feature.sales.erp` on, is read in full every `interval_minutes` (15 by default) through
// `@lavin/erp` — the only path to the ERP. Each outbound call writes one audit row (actor: the
// worker's service run, one correlation id per sync, a summary without URL, body or record data).
// The read is saved in one transaction only when it succeeded as a whole; a failure keeps the
// stored records, marks the connector down with a short code and waits 5 minutes × 2^(failures −
// 1), at most a day. Flag off or connector disabled → no outbound call at all.
import { randomUUID } from 'node:crypto';
import { ErpCallError, readErp, type ErpCall } from '@lavin/erp';
import { ERP_ENTITIES, isFeatureEnabled, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { ERP_FEATURE, storedErpDefinition, type ErpActor } from './erp-connector.ts';
import { saveErpRecords, type ErpChanges } from './erp-records.ts';

const FIRST_RETRY_MS = 5 * 60_000;
const MAX_RETRY_MS = 86_400_000;
const BATCH = 10;
const RUN = 'erp-sync';

export interface ErpSyncDeps {
  pool: Pool;
  kek: Kek;
  internalHosts?: readonly string[] | undefined;
  now?: () => Date;
}

interface Due {
  tenant_id: string;
  failures: number;
}

export const erpRetryDelayMs = (failures: number) =>
  Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);

const failureCode = (error: unknown) =>
  error instanceof ErpCallError ? error.message.slice(0, 200) : 'failed';

/** An audit-safe code of a failure's detail (`customer failed: 500` → `http_500`). */
export function shortCode(detail: string): string {
  const code = (detail.split(' failed: ')[1] ?? 'failed').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return (/^\d/.test(code) ? `http_${code}` : code).slice(0, 40);
}

/** An audit-safe code for a failed call: `http_500`, `unreachable`, `item_without_id` … */
export const failureOf = (call: ErpCall): string | null =>
  call.detail ? shortCode(call.detail) : null;

interface Caller {
  tenantId: string;
  actorType: 'user' | 'service';
  actorId: string;
  correlationId: string;
}

/** One audit row per outbound call. */
const auditCall = (pool: Pool, caller: Caller) => async (call: ErpCall) => {
  await writeAudit(pool, {
    tenant_id: caller.tenantId,
    actor_type: caller.actorType,
    actor_id: caller.actorId,
    action: 'sales.erp.call',
    entity_type: 'sales.erp_connector',
    entity_id: caller.tenantId,
    changes: { step: call.step, page: call.page, items: call.items, failure: failureOf(call) },
    outcome: call.ok ? 'success' : 'error',
    correlation_id: caller.correlationId,
  });
};

const totals = (changes: ErpChanges) => ({
  records_changed: Object.values(changes).reduce((sum, entity) => sum + entity.changed, 0),
  records_deleted: Object.values(changes).reduce((sum, entity) => sum + entity.deleted, 0),
});

async function dueConnectors(pool: Pool, now: Date) {
  const { rows } = await pool.query<Due>(
    `SELECT tenant_id, failures FROM sale.erp_connector
      WHERE enabled AND (retry_at IS NULL OR retry_at <= $1)
        AND (synced_at IS NULL OR synced_at <= $1::timestamptz - interval_minutes * interval '1 minute')
      ORDER BY synced_at NULLS FIRST, tenant_id`,
    [now],
  );
  return rows;
}

async function recordFailure(pool: Pool, due: Due, input: { code: string; now: Date }) {
  const failures = due.failures + 1;
  const retryAt = new Date(input.now.getTime() + erpRetryDelayMs(failures));
  await pool.query(
    `UPDATE sale.erp_connector SET health = 'down', health_detail = $2, checked_at = $5,
       failures = $3, retry_at = $4 WHERE tenant_id = $1`,
    [due.tenant_id, input.code, failures, retryAt, input.now],
  );
}

async function syncOne(deps: ErpSyncDeps, due: Due, now: Date) {
  const tenantId = due.tenant_id;
  const definition = await storedErpDefinition(deps.pool, deps.kek, tenantId);
  if (!definition) return recordFailure(deps.pool, due, { code: 'definition_missing', now });
  const correlationId = randomUUID();
  const caller = { tenantId, actorType: 'service', actorId: RUN, correlationId } as const;
  try {
    const onCall = auditCall(deps.pool, caller);
    const snapshot = await readErp(definition, { internalHosts: deps.internalHosts, onCall });
    await transaction(deps.pool, async (tx) => {
      const changes = await saveErpRecords(tx, { tenantId, snapshot, now });
      await tx.query(
        `UPDATE sale.erp_connector SET health = 'up', health_detail = NULL, checked_at = $2,
           synced_at = $2, failures = 0, retry_at = NULL WHERE tenant_id = $1`,
        [tenantId, now],
      );
      const changed = Object.values(changes).some((entity) => entity.changed || entity.deleted);
      if (changed)
        await writeAudit(tx, {
          tenant_id: tenantId,
          actor_type: 'service',
          actor_id: RUN,
          action: 'sales.erp.sync',
          entity_type: 'sales.erp_connector',
          entity_id: tenantId,
          changes: totals(changes),
          outcome: 'success',
          correlation_id: correlationId,
        });
    });
  } catch (error) {
    await recordFailure(deps.pool, due, { code: failureCode(error), now });
  }
}

/** Syncs the due connectors (at most a batch per pass); returns how many were tried. */
export async function syncErpConnectors(deps: ErpSyncDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  let tried = 0;
  for (const due of await dueConnectors(deps.pool, now)) {
    if (tried === BATCH) break;
    if (!(await isFeatureEnabled(deps.pool, due.tenant_id, ERP_FEATURE))) continue;
    await syncOne(deps, due, now);
    tried += 1;
  }
  return tried;
}

export type ErpTestResult =
  | { ok: true; items: Partial<Record<(typeof ERP_ENTITIES)[number], number>> }
  | { ok: false; detail: string };

/** The first page of each entity of the saved connector, saving nothing (the admin's test). */
export async function testErpConnector(deps: ErpSyncDeps, actor: ErpActor): Promise<ErpTestResult> {
  const definition = await storedErpDefinition(deps.pool, deps.kek, actor.tenantId);
  if (!definition) return { ok: false, detail: 'definition_missing' };
  const caller = { ...actor, actorType: 'user', actorId: actor.userId } as const;
  try {
    const snapshot = await readErp(definition, {
      internalHosts: deps.internalHosts,
      firstPageOnly: true,
      onCall: auditCall(deps.pool, caller),
    });
    const items = Object.fromEntries(
      ERP_ENTITIES.flatMap((entity) =>
        snapshot[entity] ? [[entity, snapshot[entity].length]] : [],
      ),
    );
    return { ok: true, items };
  } catch (error) {
    return { ok: false, detail: failureCode(error) };
  }
}
