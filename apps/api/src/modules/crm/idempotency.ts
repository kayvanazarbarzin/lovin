// Idempotency-Key (evnt.idempotency_key): the key is claimed before the side effect, so two
// concurrent requests with one key create one lead. The same key with the same body replays the
// result; with another body, or while the first request is still running, it is a conflict. Only
// the created id is stored, not the response (it holds personal data).
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

export interface KeyScope {
  tenantId: string;
  principalId: string;
  key: string;
  requestHash: Buffer;
}

export type Claim =
  | { kind: 'new' }
  | { kind: 'replay'; result: Record<string, unknown> }
  | { kind: 'conflict'; code: 'IDEMPOTENCY_KEY_REUSED' | 'IDEMPOTENCY_IN_PROGRESS' };

export const requestHash = (body: unknown) =>
  createHash('sha256').update(JSON.stringify(body)).digest();

const scopeValues = (scope: KeyScope) => [scope.tenantId, scope.principalId, scope.key];

export async function claimKey(pool: Pool, scope: KeyScope): Promise<Claim> {
  const inserted = await pool.query(
    `INSERT INTO evnt.idempotency_key (tenant_id, principal_id, key, request_hash)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [...scopeValues(scope), scope.requestHash],
  );
  if (inserted.rowCount === 1) return { kind: 'new' };
  const { rows } = await pool.query<{
    request_hash: Buffer;
    response_body: Record<string, unknown> | null;
  }>(
    `SELECT request_hash, response_body FROM evnt.idempotency_key
      WHERE tenant_id = $1 AND principal_id = $2 AND key = $3`,
    scopeValues(scope),
  );
  const row = rows[0];
  if (row && !row.request_hash.equals(scope.requestHash))
    return { kind: 'conflict', code: 'IDEMPOTENCY_KEY_REUSED' };
  if (!row?.response_body) return { kind: 'conflict', code: 'IDEMPOTENCY_IN_PROGRESS' };
  return { kind: 'replay', result: row.response_body };
}

export async function completeKey(pool: Pool, scope: KeyScope, result: Record<string, unknown>) {
  await pool.query(
    `UPDATE evnt.idempotency_key SET response_code = 201, response_body = $4
      WHERE tenant_id = $1 AND principal_id = $2 AND key = $3`,
    [...scopeValues(scope), result],
  );
}

/** Frees a claim whose request failed, so the client can retry with the same key. */
export async function releaseKey(pool: Pool, scope: KeyScope) {
  await pool.query(
    `DELETE FROM evnt.idempotency_key
      WHERE tenant_id = $1 AND principal_id = $2 AND key = $3 AND response_body IS NULL`,
    scopeValues(scope),
  );
}
