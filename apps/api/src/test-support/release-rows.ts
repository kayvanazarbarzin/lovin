// Rows E2E-04 (T-407) seeds and reads directly: prompt versions as the registry stores them, the
// traces the AI gateway writes for a prompt version, and an entity's audit rows and outbox events.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

type Json = Record<string, unknown>;
type Scope = { pool: pg.Pool; tenant: string };

export async function addVersion(
  scope: Scope,
  input: { version: number; status: 'active' | 'candidate'; createdBy: string },
) {
  const { rows } = await scope.pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version (tenant_id, prompt_key, version, body, model_ref, status,
                                      created_by)
     VALUES ($1, 'ai.reply', $2, $3, 'chat', $4, $5) RETURNING id`,
    [
      scope.tenant,
      input.version,
      `فقط از منابع پاسخ بده (نسخهٔ ${input.version}).`,
      input.status,
      input.createdBy,
    ],
  );
  return String(rows[0]?.id);
}

export async function statusOf(scope: Scope, versionId: string) {
  const { rows } = await scope.pool.query<{ status: string }>(
    'SELECT status FROM aiml.prompt_version WHERE tenant_id = $1 AND id = $2',
    [scope.tenant, versionId],
  );
  return rows[0]?.status;
}

/** One trace per entry, with that entry's safety flags. */
export async function seedTraces(scope: Scope, versionId: string, flags: string[][]) {
  for (const list of flags)
    await scope.pool.query(
      `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version,
                                        prompt_version_id, safety_flags)
       VALUES ($1, $2, 'local-chat', $3, $4)`,
      [scope.tenant, randomUUID(), versionId, list],
    );
}

export async function auditOf(scope: Scope, entityId: string) {
  const { rows } = await scope.pool.query<{ action: string; actor_type: string; changes: Json }>(
    `SELECT action, actor_type, changes FROM logs.audit_event
      WHERE tenant_id = $1 AND entity_id = $2 ORDER BY seq`,
    [scope.tenant, entityId],
  );
  return rows;
}

export async function eventsOf(scope: Scope, aggregateId: string) {
  const { rows } = await scope.pool.query<{ event_type: string; payload: Json }>(
    `SELECT event_type, payload FROM evnt.outbox
      WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY occurred_at`,
    [scope.tenant, aggregateId],
  );
  return rows;
}
