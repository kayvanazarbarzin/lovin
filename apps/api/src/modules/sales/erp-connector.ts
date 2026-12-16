// The tenant's ERP connector (T-509, SALE-011; owner 2026-12-16: Rahkaran, defined by the system
// admin, `admin.integrations.manage`, behind `feature.sales.erp`). The definition with its secrets
// is one encrypted secret, `sale.erp_connector`, written here and never returned: the view carries
// the definition without secrets and the names of the secrets set. A save keeps stored secrets the
// body leaves out only while the definition's origin stays the same (a stored password never goes
// to a new host without being typed again) and resets the sync state, so the worker reads the new
// definition on its next pass.
import type { Queryable } from '@lavin/events';
import {
  ERP_ENTITIES,
  ERP_SECRETS,
  erpHttpSchema,
  erpOrigin,
  parseErpHttpDefinition,
  readSecret,
  storeSecret,
  type ErpEntity,
  type ErpHttpDefinition,
  type ErpHttpTemplate,
  type Kek,
} from '@lavin/settings';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const ERP_CONFIGURE = 'admin.integrations.manage';
export const ERP_FEATURE = 'feature.sales.erp' as const;
const SECRET = 'sale.erp_connector';

export interface ErpActor {
  tenantId: string;
  userId: string;
  correlationId: string;
}

export interface ErpState {
  enabled: boolean;
  interval_minutes: number;
  health: 'unknown' | 'up' | 'down';
  health_detail: string | null;
  checked_at: Date | null;
  synced_at: Date | null;
  failures: number;
  retry_at: Date | null;
}

export async function erpState(db: Queryable, tenantId: string): Promise<ErpState | null> {
  const { rows } = await db.query<ErpState>(
    `SELECT enabled, interval_minutes, health, health_detail, checked_at, synced_at, failures,
            retry_at
       FROM sale.erp_connector WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows[0] ?? null;
}

/** Live records per entity. */
export async function erpCounts(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{ entity: ErpEntity; count: number }>(
    `SELECT entity, count(*)::int AS count FROM sale.erp_record
      WHERE tenant_id = $1 AND NOT deleted GROUP BY entity`,
    [tenantId],
  );
  const counts = Object.fromEntries(ERP_ENTITIES.map((entity) => [entity, 0]));
  for (const row of rows) counts[row.entity] = row.count;
  return counts as Record<ErpEntity, number>;
}

/** The stored definition; null when none or unreadable. */
export async function storedErpDefinition(
  db: Queryable,
  kek: Kek,
  tenantId: string,
): Promise<ErpHttpDefinition | null> {
  const text = await readSecret(db, kek, { tenantId, name: SECRET });
  return text ? parseErpHttpDefinition(text) : null;
}

export interface ErpConnectorInput {
  enabled: boolean;
  interval_minutes: number;
  /** The definition without secrets, and the secrets to set (others stay as stored). */
  definition: ErpHttpTemplate;
  secrets: ErpHttpDefinition['secrets'];
}

async function upsertState(tx: ClientBase, actor: ErpActor, body: ErpConnectorInput) {
  await tx.query(
    `INSERT INTO sale.erp_connector (tenant_id, enabled, interval_minutes, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id) DO UPDATE SET enabled = EXCLUDED.enabled,
       interval_minutes = EXCLUDED.interval_minutes, health = 'unknown', health_detail = NULL,
       failures = 0, retry_at = NULL, synced_at = NULL, updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [actor.tenantId, body.enabled, body.interval_minutes, actor.userId],
  );
}

/** Saves the connector; returns the issues when the merged definition is not valid. */
export async function saveErpConnector(
  tx: ClientBase,
  kek: Kek,
  input: { actor: ErpActor; body: ErpConnectorInput },
) {
  const { actor, body } = input;
  const stored = await storedErpDefinition(tx, kek, actor.tenantId);
  const origin = erpOrigin(body.definition);
  const kept = stored && origin && erpOrigin(stored) === origin ? stored.secrets : {};
  const parsed = erpHttpSchema.safeParse({
    ...body.definition,
    secrets: { ...kept, ...body.secrets },
  });
  if (!parsed.success) return { issues: parsed.error.issues };
  await storeSecret(
    tx,
    kek,
    { tenantId: actor.tenantId, name: SECRET },
    JSON.stringify(parsed.data),
  );
  await upsertState(tx, actor, body);
  await writeAudit(tx, {
    tenant_id: actor.tenantId,
    actor_type: 'user',
    actor_id: actor.userId,
    action: 'sales.erp_connector.configure',
    entity_type: 'sales.erp_connector',
    entity_id: actor.tenantId,
    changes: {
      enabled: body.enabled,
      interval_minutes: body.interval_minutes,
      origin,
      entities: ERP_ENTITIES.filter((entity) => parsed.data[entity]),
      secrets_set: Object.keys(body.secrets),
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  return { definition: parsed.data };
}

/** The definition as shown: secrets replaced by the names of those set. */
export function erpDefinitionView(definition: ErpHttpDefinition | null) {
  if (!definition) return null;
  const { secrets, ...rest } = definition;
  return { ...rest, secrets_set: ERP_SECRETS.filter((name) => secrets[name] !== undefined) };
}
