// Creative briefs (PRD CNT-002, T-313): goal, audience, channel, format, time budget, constraints
// and sources for a brand. Readable in the brand-view scope, written in the draft scope (writers
// with own-scope edit only their own briefs); hidden rows are "not found".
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

export interface BriefFields {
  title: string;
  goal: string;
  audience: string;
  channel: string;
  format: string;
  time_budget_hours: number | null;
  constraints: string;
  sources: { title: string; url?: string | undefined }[];
}

export interface BriefRow extends BriefFields {
  id: string;
  brand_id: string;
  business_unit_id: string;
  owner_id: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `x.id, x.brand_id, x.business_unit_id, x.owner_id, x.title, x.goal, x.audience,
  x.channel, x.format, x.time_budget_hours, x.constraints, x.sources, x.version, x.created_at,
  x.updated_at`;
const PLAIN = [
  'title',
  'goal',
  'audience',
  'channel',
  'format',
  'time_budget_hours',
  'constraints',
];

const columnsOf = (fields: Partial<Record<keyof BriefFields, unknown>>) => ({
  ...definedColumns(fields, PLAIN),
  ...(fields.sources ? { sources: JSON.stringify(fields.sources) } : {}),
});

export async function listBriefs(db: Queryable, access: Access, brandId?: string) {
  const scope = ownedScope(access, READ, 2);
  const { rows } = await db.query<BriefRow>(
    `SELECT ${COLUMNS} FROM cntn.brief x WHERE ($1::uuid IS NULL OR x.brand_id = $1)
        AND ${scope.text} ORDER BY x.created_at DESC, x.id LIMIT 200`,
    [brandId ?? null, ...scope.values],
  );
  return rows;
}

export async function findBrief(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = ownedScope(access, input.permission, 2);
  const { rows } = await db.query<BriefRow>(
    `SELECT ${COLUMNS} FROM cntn.brief x WHERE x.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

const payloadOf = (row: BriefRow) => ({
  brief_id: row.id,
  brand_id: row.brand_id,
  business_unit_id: row.business_unit_id,
  title: row.title,
});

/** The brand must already be in the caller's create scope (checked by the route). */
export async function createBrief(
  tx: ClientBase,
  actor: Actor,
  input: { brand: { id: string; business_unit_id: string }; fields: BriefFields },
) {
  const columns = {
    tenant_id: actor.access.tenantId,
    business_unit_id: input.brand.business_unit_id,
    brand_id: input.brand.id,
    owner_id: actor.actorId,
    ...columnsOf(input.fields),
  };
  const names = Object.keys(columns);
  const { rows } = await tx.query<BriefRow>(
    `INSERT INTO cntn.brief AS x (${names.join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING ${COLUMNS}`,
    Object.values(columns),
  );
  const row = rows[0];
  if (!row) throw new Error('brief not created');
  const changes = { created: true, title: row.title };
  const change = { entity: 'brief', id: row.id, version: 1, changes } as const;
  await recordContent(tx, actor, {
    ...change,
    action: 'content.draft.create',
    payload: payloadOf(row),
  });
  return row;
}

export type BriefUpdate =
  { kind: 'updated'; row: BriefRow } | { kind: 'missing' } | { kind: 'stale' };

export async function updateBrief(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; fields: Partial<Record<keyof BriefFields, unknown>> },
): Promise<BriefUpdate> {
  const current = await findBrief(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const target = { table: 'cntn.brief', id: input.id, returning: COLUMNS } as const;
  const row = await updateRow<BriefRow>(tx, target, columnsOf(input.fields));
  await recordContent(tx, actor, {
    entity: 'brief',
    id: row.id,
    version: Number(row.version),
    action: EDIT,
    changes: { fields: Object.keys(columnsOf(input.fields)) },
    payload: payloadOf(row),
  });
  return { kind: 'updated', row };
}
