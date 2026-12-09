// Templates (PRD CNT-009, T-317): one row per template plus numbered layout versions that are never
// changed, so a render always names the exact look it used. Read with `content.brand.view`,
// created and changed with `content.template.manage`, both by business unit; a template outside the
// caller's scope is "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { READ, recordContent, updateRow } from './content-record.ts';
import type { TemplateKind, TemplateLayout } from './template-schema.ts';

export const TEMPLATE_VIEW = READ;
export const TEMPLATE_MANAGE = 'content.template.manage';

export interface TemplateRow {
  id: string;
  brand_id: string;
  business_unit_id: string;
  kind: TemplateKind;
  name: string;
  current_version: number;
  layout: TemplateLayout;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `x.id, x.brand_id, x.business_unit_id, x.kind, x.name, x.current_version,
  x.version, x.created_at, x.updated_at`;
const WITH_LAYOUT = `${COLUMNS}, (SELECT v.layout FROM cntn.template_version v
  WHERE v.template_id = x.id AND v.number = x.current_version) AS layout`;

const unitScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'x.tenant_id', businessUnit: 'x.business_unit_id' },
    firstParameter,
  });

export async function listTemplates(
  db: Queryable,
  access: Access,
  filter: { brandId?: string | undefined; kind?: string | undefined },
) {
  const scope = unitScope(access, TEMPLATE_VIEW, 3);
  const { rows } = await db.query<TemplateRow>(
    `SELECT ${WITH_LAYOUT} FROM cntn.template x
      WHERE ($1::uuid IS NULL OR x.brand_id = $1) AND ($2::text IS NULL OR x.kind = $2)
        AND ${scope.text} ORDER BY x.kind, x.name, x.id LIMIT 500`,
    [filter.brandId ?? null, filter.kind ?? null, ...scope.values],
  );
  return rows;
}

export async function findTemplate(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = unitScope(access, input.permission, 2);
  const { rows } = await db.query<TemplateRow>(
    `SELECT ${WITH_LAYOUT} FROM cntn.template x WHERE x.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

const payloadOf = (row: TemplateRow) => ({
  template_id: row.id,
  brand_id: row.brand_id,
  business_unit_id: row.business_unit_id,
  kind: row.kind,
  name: row.name,
  current_version: row.current_version,
});

async function insertVersion(
  tx: ClientBase,
  actor: Actor,
  input: { templateId: string; number: number; layout: TemplateLayout },
) {
  await tx.query(
    `INSERT INTO cntn.template_version (template_id, number, tenant_id, layout, created_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      input.templateId,
      input.number,
      actor.access.tenantId,
      JSON.stringify(input.layout),
      actor.actorId,
    ],
  );
}

export interface NewTemplate {
  brand: { id: string; business_unit_id: string };
  kind: TemplateKind;
  name: string;
  layout: TemplateLayout;
}

/** The brand must already be in the caller's manage scope (checked by the route). */
export async function createTemplate(tx: ClientBase, actor: Actor, input: NewTemplate) {
  const { rows } = await tx.query<TemplateRow>(
    `INSERT INTO cntn.template AS x (tenant_id, business_unit_id, brand_id, kind, name)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [actor.access.tenantId, input.brand.business_unit_id, input.brand.id, input.kind, input.name],
  );
  const created = rows[0];
  if (!created) throw new Error('template not created');
  await insertVersion(tx, actor, { templateId: created.id, number: 1, layout: input.layout });
  const template = { ...created, layout: input.layout };
  await recordContent(tx, actor, {
    ...{ entity: 'template', id: template.id, version: 1, action: TEMPLATE_MANAGE },
    changes: { created: true, kind: template.kind, name: template.name },
    payload: payloadOf(template),
  });
  return template;
}

/** A new name and/or layout version for a template the caller locked. */
export async function changeTemplate(
  tx: ClientBase,
  actor: Actor,
  input: { template: TemplateRow; name?: string | undefined; layout?: TemplateLayout | undefined },
) {
  const columns: Record<string, unknown> = {};
  if (input.name !== undefined) columns.name = input.name;
  const layout = input.layout ?? input.template.layout;
  if (input.layout !== undefined) {
    columns.current_version = input.template.current_version + 1;
    const number = input.template.current_version + 1;
    await insertVersion(tx, actor, { templateId: input.template.id, number, layout });
  }
  const target = { table: 'cntn.template', id: input.template.id, returning: COLUMNS } as const;
  const template = { ...(await updateRow<TemplateRow>(tx, target, columns)), layout };
  await recordContent(tx, actor, {
    entity: 'template',
    id: template.id,
    version: Number(template.version),
    action: TEMPLATE_MANAGE,
    changes: { name: input.name, version_number: columns.current_version },
    payload: payloadOf(template),
  });
  return template;
}

/** The layout of one version (renders name the version they used). */
export async function templateLayoutAt(db: Queryable, templateId: string, number: number) {
  const { rows } = await db.query<{ layout: TemplateLayout }>(
    'SELECT layout FROM cntn.template_version WHERE template_id = $1 AND number = $2',
    [templateId, number],
  );
  return rows[0]?.layout;
}
