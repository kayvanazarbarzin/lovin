import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { documentFilter, type Acl } from './access.ts';
import type { KnowledgeDocument, KnowledgeType } from './schema.ts';

type Database = Pick<Pool, 'query'>;
export const DOCUMENT_COLUMNS = `id, title, version, status, classification, acl_scope_type,
  acl_scope_ids, file_type, failure_reason, created_at, updated_at,
  (SELECT count(*)::int FROM know.chunk c WHERE c.document_id = d.id AND c.doc_version = d.version)
    AS chunk_count`;

export interface NewDocument {
  tenantId: string;
  userId: string;
  title: string;
  classification: string;
  acl: Acl;
  objectKey: string;
  fileType: KnowledgeType;
}

export async function insertDocument(db: Database, input: NewDocument) {
  const { rows } = await db.query<KnowledgeDocument>(
    `INSERT INTO know.document AS d (tenant_id, title, source_type, source_ref, classification,
       acl_scope_type, acl_scope_ids, object_key, file_type, created_by, uploaded_by)
     VALUES ($1, $2, 'upload', $3, $4, $5, $6, $3, $7, $8, $8) RETURNING ${DOCUMENT_COLUMNS}`,
    [
      input.tenantId,
      input.title,
      input.objectKey,
      input.classification,
      input.acl.type,
      input.acl.ids,
      input.fileType,
      input.userId,
    ],
  );
  return rows[0] as KnowledgeDocument;
}

export async function listDocuments(db: Database, access: Access, status?: string) {
  const filter = documentFilter(access, 'ai.knowledge.view', 2);
  const { rows } = await db.query<KnowledgeDocument>(
    `SELECT ${DOCUMENT_COLUMNS} FROM know.document d
      WHERE ($1::text IS NULL OR status = $1) AND ${filter.text}
      ORDER BY created_at DESC LIMIT 500`,
    [status ?? null, ...filter.values],
  );
  return rows;
}

/** The document if the caller holds `permission` on it; `lock` takes a row lock (transaction). */
export async function findDocument(
  db: Database,
  access: Access,
  target: { id: string; permission: string; lock?: boolean },
) {
  const filter = documentFilter(access, target.permission, 2);
  const { rows } = await db.query<KnowledgeDocument & { object_key: string | null }>(
    `SELECT ${DOCUMENT_COLUMNS}, object_key FROM know.document d WHERE id = $1 AND ${filter.text}
     ${target.lock ? 'FOR UPDATE' : ''}`,
    [target.id, ...filter.values],
  );
  return rows[0];
}

export async function replaceFile(
  db: Database,
  target: { id: string; title?: string | undefined },
  file: { objectKey: string; fileType: KnowledgeType; uploadedBy: string },
) {
  const { rows } = await db.query<KnowledgeDocument>(
    `UPDATE know.document AS d SET version = version + 1, status = 'pending', failure_reason = NULL,
            source_ref = $2, object_key = $2, file_type = $3, title = coalesce($4, title),
            uploaded_by = $5, updated_at = now()
      WHERE id = $1 RETURNING ${DOCUMENT_COLUMNS}`,
    [target.id, file.objectKey, file.fileType, target.title ?? null, file.uploadedBy],
  );
  return rows[0] as KnowledgeDocument;
}

export async function deleteDocument(db: Database, id: string) {
  await db.query('DELETE FROM know.document WHERE id = $1', [id]);
}
