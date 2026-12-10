import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import type { DraftInput, DraftPatch, PromptDetail, PromptStatus } from './schema.ts';

type Database = Pick<Pool, 'query'>;
const LIST = `id, prompt_key AS key, version, status, model_ref, params, eval_run_id,
  created_by, approved_by, created_at`;
const DETAIL = `${LIST}, body`;
const TABLE = 'aiml.prompt_version';

export async function listPrompts(db: Database, access: Access, key?: string) {
  const scope = scopeFilter(access, 'ai.prompt.view', {
    columns: { tenant: 'tenant_id' },
    firstParameter: 2,
  });
  const { rows } = await db.query(
    `SELECT ${LIST} FROM ${TABLE} WHERE ($1::text IS NULL OR prompt_key = $1) AND ${scope.text}
      ORDER BY prompt_key, version DESC LIMIT 500`,
    [key ?? null, ...scope.values],
  );
  return rows as Omit<PromptDetail, 'body'>[];
}

export async function findPrompt(db: Database, access: Access, id: string, permission: string) {
  const scope = scopeFilter(access, permission, {
    columns: { tenant: 'tenant_id' },
    firstParameter: 2,
  });
  const { rows } = await db.query<PromptDetail>(
    `SELECT ${DETAIL} FROM ${TABLE} WHERE id = $1 AND ${scope.text}`,
    [id, ...scope.values],
  );
  return rows[0];
}

/** Serializes every status change of one prompt key inside the transaction. */
export async function lockKey(db: Database, tenantId: string, key: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['prompt-version', tenantId, key]),
  ]);
}

export async function insertDraft(
  db: Database,
  owner: { tenantId: string; userId: string },
  draft: DraftInput,
) {
  const { rows } = await db.query<PromptDetail>(
    `INSERT INTO ${TABLE} (tenant_id, prompt_key, version, body, model_ref, params, status, created_by)
     SELECT $1, $2, coalesce(max(version), 0) + 1, $3, $4, $5, 'draft', $6
       FROM ${TABLE} WHERE tenant_id = $1 AND prompt_key = $2
     RETURNING ${DETAIL}`,
    [owner.tenantId, draft.key, draft.body, draft.model_ref, draft.params, owner.userId],
  );
  return rows[0] as PromptDetail;
}

/** The editor becomes the author, so the activation check compares against the last writer. */
export async function updateDraft(
  db: Database,
  row: { tenantId: string; id: string; userId: string },
  patch: DraftPatch,
) {
  const { rows } = await db.query<PromptDetail>(
    `UPDATE ${TABLE} SET body = coalesce($3, body), model_ref = coalesce($4, model_ref),
            params = coalesce($5, params), created_by = $6
      WHERE tenant_id = $1 AND id = $2 RETURNING ${DETAIL}`,
    [
      row.tenantId,
      row.id,
      patch.body ?? null,
      patch.model_ref ?? null,
      patch.params ?? null,
      row.userId,
    ],
  );
  return rows[0] as PromptDetail;
}

export async function deleteDraft(db: Database, tenantId: string, id: string) {
  await db.query(`DELETE FROM ${TABLE} WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`, [
    tenantId,
    id,
  ]);
}

export async function setStatus(
  db: Database,
  row: { tenantId: string; id: string; status: PromptStatus },
  approval?: { approvedBy: string; evalRunId: string },
) {
  const { rows } = await db.query<PromptDetail>(
    `UPDATE ${TABLE}
        SET status = $3, approved_by = coalesce($4, approved_by),
            eval_run_id = coalesce($5, eval_run_id)
      WHERE tenant_id = $1 AND id = $2 RETURNING ${DETAIL}`,
    [row.tenantId, row.id, row.status, approval?.approvedBy ?? null, approval?.evalRunId ?? null],
  );
  return rows[0] as PromptDetail;
}

/** A version by id in the tenant, without a permission scope (the release process). */
export async function versionById(db: Database, tenantId: string, id: string) {
  const { rows } = await db.query<PromptDetail>(
    `SELECT ${DETAIL} FROM ${TABLE} WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
  return rows[0];
}

export async function activeVersion(db: Database, tenantId: string, key: string) {
  const { rows } = await db.query<PromptDetail>(
    `SELECT ${DETAIL} FROM ${TABLE} WHERE tenant_id = $1 AND prompt_key = $2 AND status = 'active'`,
    [tenantId, key],
  );
  return rows[0];
}
