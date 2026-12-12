// /sales/territories (T-503, SALE-010): a territory is a tenant-wide set of customer groups, read
// with `sales.quota.view` and managed with `sales.quota.manage` at any scope (owner 2026-12-12).
// A deal is in a territory while its account is a member of one of the territory's groups, so it
// moves with the account's group membership; deals are listed inside the `crm.deal.view` scope.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import {
  idParams,
  ifMatch,
  territoryCreate,
  territoryDeal,
  territoryOut,
  territoryPatch,
  versionOf,
} from './quota-schema.ts';
import { FEATURE, lock, MANAGE, recordChange, VIEW, type QuotaOptions } from './quota-store.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
type Db = ClientBase | QuotaOptions['pool'];
const tags = ['sales'];
const view = { permission: VIEW, feature: FEATURE };
const manage = { permission: MANAGE, feature: FEATURE };

interface TerritoryRow {
  id: string;
  name: string;
  group_ids: string[];
  groups: { id: string; key: string; name: string }[];
  version: number;
  updated_at: Date;
}
type Refusal = { status: 404 | 409 | 412 | 422; code: string };
type Outcome = TerritoryRow | Refusal;
const refused = (outcome: Outcome): outcome is Refusal => 'status' in outcome;

const SELECT = `SELECT t.id, t.name, t.group_ids, t.version, t.updated_at,
       coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'key', g.key, 'name', g.name)
                                  ORDER BY g.name)
                   FROM sale.customer_group g
                  WHERE g.tenant_id = t.tenant_id AND g.id = ANY (t.group_ids)
                    AND g.deleted_at IS NULL), '[]') AS groups
  FROM sale.territory t`;

const toTerritory = (row: TerritoryRow) => ({
  id: row.id,
  name: row.name,
  groups: row.groups,
  version: row.version,
  updated_at: row.updated_at.toISOString(),
});

async function liveTerritory(db: Db, tenantId: string, id: string, forUpdate = false) {
  const { rows } = await db.query<TerritoryRow>(
    `${SELECT} WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL
      ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
    [tenantId, id],
  );
  return rows[0] ?? null;
}

interface Draft {
  id?: string | undefined;
  name?: string | undefined;
  groupIds?: string[] | undefined;
}

/** Why a new name or group list cannot be saved, under the tenant's territory lock. */
async function invalid(tx: ClientBase, tenantId: string, draft: Draft): Promise<Refusal | null> {
  if (draft.groupIds) {
    const { rows } = await tx.query<{ live: number }>(
      `SELECT count(*)::int AS live FROM sale.customer_group
        WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND deleted_at IS NULL`,
      [tenantId, draft.groupIds],
    );
    if (rows[0]?.live !== draft.groupIds.length) return { status: 422, code: 'UNKNOWN_GROUP' };
  }
  if (draft.name === undefined) return null;
  const { rowCount } = await tx.query(
    `SELECT 1 FROM sale.territory WHERE tenant_id = $1 AND name = $2 AND deleted_at IS NULL
        AND id IS DISTINCT FROM $3::uuid`,
    [tenantId, draft.name, draft.id ?? null],
  );
  return rowCount ? { status: 409, code: 'TERRITORY_NAME_TAKEN' } : null;
}

interface Save {
  access: Access;
  id?: string;
  version?: number;
  body: z.infer<typeof territoryPatch>;
  correlationId: string;
}

/** Creates the territory (no `id`) or edits it at `version`. */
async function saveTerritory(tx: ClientBase, save: Save): Promise<Outcome> {
  const { access, body } = save;
  await lock(tx, `territories:${access.tenantId}`);
  const current = save.id ? await liveTerritory(tx, access.tenantId, save.id, true) : null;
  if (save.id && !current) return { status: 404, code: 'NOT_FOUND' };
  if (current && current.version !== save.version) return { status: 412, code: 'VERSION_CONFLICT' };
  const draft = { id: save.id, name: body.name, groupIds: body.group_ids };
  const refusal = await invalid(tx, access.tenantId, draft);
  if (refusal) return refusal;
  const { rows } = await tx.query<{ id: string }>(
    current
      ? `UPDATE sale.territory SET name = coalesce($2, name), group_ids = coalesce($3, group_ids),
                version = version + 1, updated_at = now()
          WHERE id = $4 AND tenant_id = $1 RETURNING id`
      : `INSERT INTO sale.territory (tenant_id, name, group_ids, created_by)
         VALUES ($1, $2, $3, $4) RETURNING id`,
    [access.tenantId, body.name ?? null, body.group_ids ?? null, current?.id ?? access.userId],
  );
  const id = (rows[0] as { id: string }).id;
  const saved = (await liveTerritory(tx, access.tenantId, id)) as TerritoryRow;
  const facts = { name: saved.name, group_ids: saved.group_ids, fields: Object.keys(body) };
  const change = { access, entity: 'territory', id: saved.id, version: saved.version } as const;
  const kind = current ? 'updated' : 'created';
  await recordChange(tx, { ...change, kind, facts, correlationId: save.correlationId });
  return saved;
}

async function removeTerritory(tx: ClientBase, save: Save): Promise<Outcome> {
  const { access } = save;
  await lock(tx, `territories:${access.tenantId}`);
  const current = await liveTerritory(tx, access.tenantId, save.id ?? '', true);
  if (!current) return { status: 404, code: 'NOT_FOUND' };
  if (current.version !== save.version) return { status: 412, code: 'VERSION_CONFLICT' };
  const { rowCount } = await tx.query(
    `SELECT 1 FROM sale.quota WHERE tenant_id = $1 AND owner_type = 'territory'
        AND owner_id = $2 AND deleted_at IS NULL`,
    [access.tenantId, current.id],
  );
  if (rowCount) return { status: 409, code: 'TERRITORY_IN_USE' };
  await tx.query('UPDATE sale.territory SET deleted_at = now() WHERE id = $1', [current.id]);
  const change = { access, entity: 'territory', id: current.id, version: current.version } as const;
  const facts = { name: current.name, group_ids: current.group_ids };
  await recordChange(tx, { ...change, kind: 'deleted', facts, correlationId: save.correlationId });
  return current;
}

/** Deals whose account is in one of the groups, inside the caller's `crm.deal.view` scope. */
async function territoryDeals(db: Db, access: Access, groupIds: string[]) {
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: {
      tenant: 'r.tenant_id',
      team: 'r.team_id',
      businessUnit: 'o.business_unit_id',
      assignee: 'r.owner_user_id',
      owner: 'r.owner_user_id',
    },
    firstParameter: 2,
  });
  const { rows } = await db.query<{
    record_id: string;
    title: string | null;
    stage: string | null;
    owner_user_id: string | null;
    team_id: string | null;
  }>(
    `SELECT r.record_id, r.fields->>'title' AS title, r.fields->>'stage' AS stage,
            r.owner_user_id, r.team_id
       FROM sale.crm_record r LEFT JOIN orgs.team o ON o.id = r.team_id
      WHERE r.entity = 'deal' AND NOT r.deleted AND ${scope.text}
        AND EXISTS (SELECT 1 FROM sale.customer_group_member m
                     WHERE m.tenant_id = r.tenant_id AND m.member AND m.group_id = ANY ($1::uuid[])
                       AND m.account_id::text = r.fields->>'account_id')
      ORDER BY r.changed_at DESC, r.record_id LIMIT 200`,
    [groupIds, ...scope.values],
  );
  return rows.map((row) => ({
    id: recordAggregateId(access.tenantId, 'deal', row.record_id),
    title: row.title ?? '',
    stage: row.stage ?? '',
    owner_id: row.owner_user_id,
    team_id: row.team_id,
  }));
}

function reads(app: App, options: QuotaOptions) {
  const list = z.object({ items: z.array(territoryOut) });
  app.get(
    '/sales/territories',
    { config: view, schema: { tags, response: { 200: list } } },
    async (request) => {
      const { rows } = await options.pool.query<TerritoryRow>(
        `${SELECT} WHERE t.tenant_id = $1 AND t.deleted_at IS NULL ORDER BY t.name LIMIT 500`,
        [(request.access as Access).tenantId],
      );
      return { items: rows.map(toTerritory) };
    },
  );
  const deals = z.object({ items: z.array(territoryDeal) });
  app.get(
    '/sales/territories/:id/deals',
    { config: view, schema: { tags, params: idParams, response: { 200: deals } } },
    async (request, reply) => {
      const access = request.access as Access;
      const territory = await liveTerritory(options.pool, access.tenantId, request.params.id);
      if (!territory) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      return { items: await territoryDeals(options.pool, access, territory.group_ids) };
    },
  );
}

function create(app: App, options: QuotaOptions) {
  app.post(
    '/sales/territories',
    { config: manage, schema: { tags, body: territoryCreate, response: { 201: territoryOut } } },
    async (request, reply) => {
      const access = request.access as Access;
      const save = { access, body: request.body, correlationId: request.id };
      const outcome = await transaction(options.pool, (tx) => saveTerritory(tx, save));
      if (refused(outcome)) return sendProblem(request, reply, outcome);
      return reply.code(201).header('etag', '"1"').send(toTerritory(outcome));
    },
  );
}

const editSchema = { tags, params: idParams, headers: ifMatch };
const target = (request: {
  params: { id: string };
  headers: { 'if-match': string };
  id: string;
}) => ({
  id: request.params.id,
  version: versionOf(request.headers['if-match']),
  correlationId: request.id,
});

function changes(app: App, options: QuotaOptions) {
  app.patch(
    '/sales/territories/:id',
    {
      config: manage,
      schema: { ...editSchema, body: territoryPatch, response: { 200: territoryOut } },
    },
    async (request, reply) => {
      const save = { access: request.access as Access, ...target(request), body: request.body };
      const outcome = await transaction(options.pool, (tx) => saveTerritory(tx, save));
      if (refused(outcome)) return sendProblem(request, reply, outcome);
      return reply.header('etag', `"${outcome.version}"`).send(toTerritory(outcome));
    },
  );
  app.delete(
    '/sales/territories/:id',
    { config: manage, schema: { ...editSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const save = { access: request.access as Access, ...target(request), body: {} };
      const outcome = await transaction(options.pool, (tx) => removeTerritory(tx, save));
      if (refused(outcome)) return sendProblem(request, reply, outcome);
      return reply.code(204).send(null);
    },
  );
}

/** Mounted by `quotaRoutes`: territories and quotas are one feature. */
export function territoryRoutes(app: App, options: QuotaOptions) {
  reads(app, options);
  create(app, options);
  changes(app, options);
}
