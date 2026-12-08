// Idea inbox (PRD CNT-003, T-313): text, link, file and voice note (assets), category, tags,
// priority, owner and source, per brand. A new idea is compared with the unit's earlier ideas and
// keeps its best duplicate candidate; editing the text compares again. Readable in the brand-view
// scope, written in the draft scope (own-scope writers edit only their own ideas).
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import {
  definedColumns,
  EDIT,
  ownedScope,
  READ,
  recordContent,
  updateRow,
} from './content-record.ts';
import type { Candidate } from './idea-checks.ts';

export interface IdeaFields {
  body: string;
  link: string | null;
  asset_id: string | null;
  voice_asset_id: string | null;
  brief_id: string | null;
  category: string;
  tags: string[];
  priority: number;
  source: string;
}

export interface IdeaRow extends IdeaFields {
  id: string;
  brand_id: string;
  business_unit_id: string;
  owner_id: string;
  status: 'new' | 'converted' | 'archived';
  duplicate_of_id: string | null;
  duplicate_score: number | null;
  task_id: string | null;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export const IDEA_COLUMNS = `x.id, x.brand_id, x.business_unit_id, x.owner_id, x.body, x.link,
  x.asset_id, x.voice_asset_id, x.brief_id, x.category, x.tags, x.priority, x.source, x.status,
  x.duplicate_of_id, x.duplicate_score, x.task_id, x.version, x.created_at, x.updated_at`;
const PLAIN = [
  'body',
  'link',
  'asset_id',
  'voice_asset_id',
  'brief_id',
  'category',
  'tags',
  'priority',
  'source',
];

export interface IdeaFilter {
  brandId?: string | undefined;
  status?: string | undefined;
  tag?: string | undefined;
}

export async function listIdeas(db: Queryable, access: Access, filter: IdeaFilter) {
  const scope = ownedScope(access, READ, 4);
  const { rows } = await db.query<IdeaRow>(
    `SELECT ${IDEA_COLUMNS} FROM cntn.idea x
      WHERE ($1::uuid IS NULL OR x.brand_id = $1) AND ($2::text IS NULL OR x.status = $2)
        AND ($3::text IS NULL OR $3 = ANY (x.tags)) AND ${scope.text}
      ORDER BY x.priority, x.created_at DESC, x.id LIMIT 200`,
    [filter.brandId ?? null, filter.status ?? null, filter.tag ?? null, ...scope.values],
  );
  return rows;
}

export async function findIdea(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = ownedScope(access, input.permission, 2);
  const { rows } = await db.query<IdeaRow>(
    `SELECT ${IDEA_COLUMNS} FROM cntn.idea x WHERE x.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export const ideaPayload = (row: IdeaRow) => ({
  idea_id: row.id,
  brand_id: row.brand_id,
  business_unit_id: row.business_unit_id,
  status: row.status,
  duplicate_of_id: row.duplicate_of_id,
  task_id: row.task_id,
});

export interface TextMatch {
  normalized: string;
  vector: number[] | null;
  best: Candidate | undefined;
}

const matchColumns = (match: TextMatch) => ({
  normalized_body: match.normalized,
  embedding: match.vector ? JSON.stringify(match.vector) : null,
  duplicate_of_id: match.best?.id ?? null,
  duplicate_score: match.best?.score ?? null,
});

export async function createIdea(
  tx: ClientBase,
  actor: Actor,
  input: { brand: { id: string; business_unit_id: string }; fields: IdeaFields; match: TextMatch },
) {
  const columns = {
    tenant_id: actor.access.tenantId,
    business_unit_id: input.brand.business_unit_id,
    brand_id: input.brand.id,
    owner_id: actor.actorId,
    ...definedColumns({ ...input.fields }, PLAIN),
    ...matchColumns(input.match),
  };
  const names = Object.keys(columns);
  const { rows } = await tx.query<IdeaRow>(
    `INSERT INTO cntn.idea AS x (${names.join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING ${IDEA_COLUMNS}`,
    Object.values(columns),
  );
  const row = rows[0];
  if (!row) throw new Error('idea not created');
  await recordContent(tx, actor, {
    entity: 'idea',
    id: row.id,
    version: 1,
    action: 'content.draft.create',
    changes: { created: true, duplicate_of_id: row.duplicate_of_id },
    payload: ideaPayload(row),
  });
  return row;
}

export interface IdeaEdit {
  fields: Partial<Record<keyof IdeaFields | 'status' | 'task_id', unknown>>;
  /** Present when the text changed. */
  match?: TextMatch | undefined;
}

/** Writes an edit to a locked, current idea (version and state checked by the caller). */
export async function writeIdeaEdit(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; edit: IdeaEdit },
) {
  const { edit } = input;
  const columns = {
    ...definedColumns(edit.fields, [...PLAIN, 'status', 'task_id']),
    ...(edit.match ? matchColumns(edit.match) : {}),
  };
  const target = { table: 'cntn.idea', id: input.id, returning: IDEA_COLUMNS } as const;
  const row = await updateRow<IdeaRow>(tx, target, columns);
  await recordContent(tx, actor, {
    entity: 'idea',
    id: row.id,
    version: Number(row.version),
    action: EDIT,
    changes: { fields: Object.keys(columns) },
    payload: ideaPayload(row),
  });
  return row;
}
