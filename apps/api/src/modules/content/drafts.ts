// Content drafts (PRD CNT-005/CNT-007, T-315): one row per draft plus numbered versions that are
// never changed. Read with `content.draft.view`, created with `content.draft.create`, saved and
// rolled back with `content.draft.edit` (own-scope writers only their own drafts); a draft outside
// the caller's scope is "not found".
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { CREATE, EDIT, ownedScope, recordContent, updateRow } from './content-record.ts';
import type { DraftBody } from './draft-body.ts';

export const DRAFT_VIEW = 'content.draft.view';
export const DRAFT_COMMENT = 'content.draft.comment';

export interface DraftRow {
  id: string;
  brand_id: string;
  business_unit_id: string;
  brief_id: string | null;
  /** Campaign and idea of a draft made in batch from ideas (T-323). */
  campaign_id: string | null;
  idea_id: string | null;
  format: string;
  title: string;
  owner_id: string;
  current_version: number;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export interface VersionMeta {
  number: number;
  restored_from: number | null;
  created_by: string;
  created_at: Date;
  ai: Record<string, unknown> | null;
}
export type VersionRow = VersionMeta & { body: DraftBody };

const COLUMNS = `x.id, x.brand_id, x.business_unit_id, x.brief_id, x.campaign_id, x.idea_id, x.format,
  x.title, x.owner_id, x.current_version, x.version, x.created_at, x.updated_at`;
const META = 'number, restored_from, created_by, created_at, ai';

export interface DraftFilter {
  brandId?: string | undefined;
  format?: string | undefined;
}

export async function listDrafts(db: Queryable, access: Access, filter: DraftFilter) {
  const scope = ownedScope(access, DRAFT_VIEW, 3);
  const { rows } = await db.query<DraftRow>(
    `SELECT ${COLUMNS} FROM cntn.draft x
      WHERE ($1::uuid IS NULL OR x.brand_id = $1) AND ($2::text IS NULL OR x.format = $2)
        AND ${scope.text} ORDER BY x.updated_at DESC, x.id LIMIT 200`,
    [filter.brandId ?? null, filter.format ?? null, ...scope.values],
  );
  return rows;
}

export async function findDraft(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = ownedScope(access, input.permission, 2);
  const { rows } = await db.query<DraftRow>(
    `SELECT ${COLUMNS} FROM cntn.draft x WHERE x.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export async function listVersions(db: Queryable, draftId: string) {
  const { rows } = await db.query<VersionMeta>(
    `SELECT ${META} FROM cntn.draft_version WHERE draft_id = $1 ORDER BY number DESC`,
    [draftId],
  );
  return rows;
}

export async function findVersion(db: Queryable, draftId: string, number: number) {
  const { rows } = await db.query<VersionRow>(
    `SELECT ${META}, body FROM cntn.draft_version WHERE draft_id = $1 AND number = $2`,
    [draftId, number],
  );
  return rows[0];
}

/** The owner and everyone who saved a version or commented, for names and mention choices. */
export async function draftPeople(db: Queryable, draft: DraftRow) {
  const { rows } = await db.query<{ id: string; display_name: string }>(
    `SELECT u.id, u.display_name FROM orgs.user_profile u
      WHERE u.id = $2
         OR u.id IN (SELECT created_by FROM cntn.draft_version WHERE draft_id = $1)
         OR u.id IN (SELECT author_id FROM cntn.comment WHERE draft_id = $1)
      ORDER BY u.display_name, u.id`,
    [draft.id, draft.owner_id],
  );
  return rows;
}

const payloadOf = (row: DraftRow) => ({
  draft_id: row.id,
  brand_id: row.brand_id,
  business_unit_id: row.business_unit_id,
  format: row.format,
  title: row.title,
  current_version: row.current_version,
});

async function insertVersion(
  tx: ClientBase,
  actor: Actor,
  input: { draftId: string; number: number; body: DraftBody; restoredFrom: number | null },
) {
  const { rows } = await tx.query<VersionRow>(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, restored_from, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${META}, body`,
    [
      input.draftId,
      input.number,
      actor.access.tenantId,
      JSON.stringify(input.body),
      input.restoredFrom,
      actor.actorId,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('draft version not created');
  return row;
}

export interface NewDraft {
  brand: { id: string; business_unit_id: string };
  briefId: string | null;
  format: string;
  title: string;
  body: DraftBody;
  origin?: { campaignId: string; ideaId: string | null };
}

/** The brand must already be in the caller's create scope (checked by the route). */
export async function createDraft(tx: ClientBase, actor: Actor, input: NewDraft) {
  const { rows } = await tx.query<DraftRow>(
    `INSERT INTO cntn.draft AS x
       (tenant_id, business_unit_id, brand_id, brief_id, format, title, owner_id, campaign_id, idea_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      input.brand.business_unit_id,
      input.brand.id,
      input.briefId,
      input.format,
      input.title,
      actor.actorId,
      input.origin?.campaignId ?? null,
      input.origin?.ideaId ?? null,
    ],
  );
  const draft = rows[0];
  if (!draft) throw new Error('draft not created');
  const saved = await insertVersion(tx, actor, {
    draftId: draft.id,
    number: 1,
    body: input.body,
    restoredFrom: null,
  });
  const changes = { created: true, title: draft.title, format: draft.format };
  await recordContent(tx, actor, {
    ...{ entity: 'draft', id: draft.id, version: 1, action: CREATE, changes },
    payload: payloadOf(draft),
  });
  return { draft, saved };
}

/** Appends the next version to a draft the caller locked; rollback passes `restoredFrom`. */
export async function addVersion(
  tx: ClientBase,
  actor: Actor,
  input: { draft: DraftRow; body: DraftBody; restoredFrom: number | null },
) {
  const number = input.draft.current_version + 1;
  const saved = await insertVersion(tx, actor, { ...input, draftId: input.draft.id, number });
  const target = { table: 'cntn.draft', id: input.draft.id, returning: COLUMNS } as const;
  const draft = await updateRow<DraftRow>(tx, target, { current_version: number });
  await recordContent(tx, actor, {
    entity: 'draft',
    id: draft.id,
    version: Number(draft.version),
    action: EDIT,
    changes: { version_number: number, restored_from: input.restoredFrom },
    payload: payloadOf(draft),
  });
  return { draft, saved };
}
