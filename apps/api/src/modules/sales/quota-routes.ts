// /sales/quotas (T-503, SALE-010): a target amount for one owner (user, team, territory or customer
// group) over a Jalali month or quarter. Every quota names its responsible team (a user's: one of
// the user's teams; a team's: itself) and is read and managed inside the caller's team scope of
// `sales.quota.view|manage`. A quota overlapping in time a live quota of the same owner is refused.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { forecastRoutes } from './forecast-routes.ts';
import { periodBounds, type Period } from './quota-period.ts';
import { quotaTeamRoutes } from './quota-teams.ts';
import { territoryRoutes } from './territory-routes.ts';
import {
  idParams,
  ifMatch,
  quotaCreate,
  quotaOut,
  quotaPatch,
  quotaQuery,
  toQuota,
  versionOf,
  type OwnerType,
  type QuotaCreate,
  type QuotaPatch,
  type QuotaRow,
} from './quota-schema.ts';
import {
  FEATURE,
  findQuota,
  MANAGE,
  overlaps,
  QUOTA_SCOPE,
  quotaSelect,
  recordChange,
  tenantTimeZone,
  VIEW,
  type QuotaOptions,
} from './quota-store.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['sales'];
const view = { permission: VIEW, feature: FEATURE };
const manage = { permission: MANAGE, feature: FEATURE };

interface Refusal {
  status: 403 | 404 | 409 | 412 | 422;
  code: string;
  /** Refused by scope: answered through `sendDenied`, which audits it. */
  denied?: boolean;
}
type Outcome = QuotaRow | Refusal;
const refused = (outcome: Outcome): outcome is Refusal => 'status' in outcome;

const OWNER_SQL: Record<OwnerType, string> = {
  user: `SELECT 1 FROM orgs.team_member m JOIN orgs.user_profile u ON u.id = m.user_id
          WHERE u.tenant_id = $1 AND m.user_id = $2 AND m.team_id = $3`,
  team: 'SELECT 1 FROM orgs.team WHERE tenant_id = $1 AND id = $2',
  territory: 'SELECT 1 FROM sale.territory WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
  group:
    'SELECT 1 FROM sale.customer_group WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
};

/** The responsible team of a new quota when it is in the caller's manage scope. */
async function responsibleTeam(tx: ClientBase, access: Access, body: QuotaCreate) {
  const own = body.owner_type === 'team';
  const teamId = own ? body.owner_id : body.team_id;
  if (!teamId || (own && body.team_id && body.team_id !== teamId))
    return { status: 422, code: 'QUOTA_TEAM' } as const;
  const scope = scopeFilter(access, MANAGE, {
    columns: { tenant: 't.tenant_id', team: 't.id', businessUnit: 't.business_unit_id' },
    firstParameter: 3,
  });
  const { rows } = await tx.query<{ allowed: boolean }>(
    `SELECT (${scope.text}) AS allowed FROM orgs.team t WHERE t.tenant_id = $1 AND t.id = $2`,
    [access.tenantId, teamId, ...scope.values],
  );
  if (!rows[0]) return { status: 422, code: 'QUOTA_TEAM' } as const;
  if (!rows[0].allowed) return { status: 403, code: 'AUTHZ_DENIED', denied: true } as const;
  return teamId;
}

async function readQuota(tx: ClientBase, tenantId: string, id: string) {
  const { rows } = await tx.query<QuotaRow>(
    `${quotaSelect()} WHERE q.tenant_id = $1 AND q.id = $2`,
    [tenantId, id],
  );
  return rows[0] as QuotaRow;
}

const facts = (row: QuotaRow) => ({
  owner_type: row.owner_type,
  owner_id: row.owner_id,
  team_id: row.team_id,
  period: { kind: row.period_kind, year: row.period_year, number: row.period_number },
  target_amount: Number(row.target_amount),
  currency: row.currency,
});

async function createQuota(
  tx: ClientBase,
  access: Access,
  body: QuotaCreate,
  correlationId: string,
): Promise<Outcome> {
  const teamId = await responsibleTeam(tx, access, body);
  if (typeof teamId !== 'string') return teamId;
  const owner = body.owner_type === 'user' ? [body.owner_id, teamId] : [body.owner_id];
  const found = await tx.query(OWNER_SQL[body.owner_type], [access.tenantId, ...owner]);
  if (!found.rowCount) return { status: 422, code: 'QUOTA_OWNER' } as const;
  const bounds = periodBounds(body.period, await tenantTimeZone(tx, access.tenantId));
  const span = { tenantId: access.tenantId, ownerType: body.owner_type, ownerId: body.owner_id };
  if (await overlaps(tx, { ...span, ...bounds }))
    return { status: 409, code: 'QUOTA_OVERLAP' } as const;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO sale.quota (tenant_id, team_id, owner_type, owner_id, period_kind, period_year,
       period_number, starts_at, ends_at, target_amount, currency, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [
      access.tenantId,
      teamId,
      body.owner_type,
      body.owner_id,
      body.period.kind,
      body.period.year,
      body.period.number,
      bounds.startsAt,
      bounds.endsAt,
      body.target_amount,
      body.currency,
      access.userId,
    ],
  );
  const row = await readQuota(tx, access.tenantId, (rows[0] as { id: string }).id);
  const change = { access, entity: 'quota', id: row.id, version: 1, correlationId } as const;
  await recordChange(tx, { ...change, kind: 'created', facts: facts(row) });
  return row;
}

interface Edit {
  id: string;
  version: number;
  patch?: QuotaPatch;
  correlationId: string;
}

/** The live quota to change, inside the caller's manage scope and at the expected version. */
async function editable(tx: ClientBase, access: Access, edit: Edit): Promise<Outcome> {
  const found = await findQuota(tx, access, { id: edit.id, permission: MANAGE, forUpdate: true });
  if (!found) return { status: 404, code: 'NOT_FOUND' };
  if (!found.allowed) return { status: 404, code: 'NOT_FOUND', denied: true };
  if (found.version !== edit.version) return { status: 412, code: 'VERSION_CONFLICT' };
  return found;
}

async function saveQuota(tx: ClientBase, access: Access, edit: Edit): Promise<Outcome> {
  const current = await editable(tx, access, edit);
  if (refused(current)) return current;
  const patch = edit.patch ?? {};
  const period: Period = patch.period ?? {
    kind: current.period_kind,
    year: current.period_year,
    number: current.period_number,
  };
  const bounds = periodBounds(period, await tenantTimeZone(tx, access.tenantId));
  const span = { tenantId: access.tenantId, ownerType: current.owner_type, except: current.id };
  if (await overlaps(tx, { ...span, ownerId: current.owner_id, ...bounds }))
    return { status: 409, code: 'QUOTA_OVERLAP' };
  await tx.query(
    `UPDATE sale.quota SET period_kind = $2, period_year = $3, period_number = $4, starts_at = $5,
            ends_at = $6, target_amount = coalesce($7, target_amount),
            currency = coalesce($8, currency), version = version + 1, updated_at = now()
      WHERE id = $1`,
    [
      current.id,
      period.kind,
      period.year,
      period.number,
      bounds.startsAt,
      bounds.endsAt,
      patch.target_amount ?? null,
      patch.currency ?? null,
    ],
  );
  const row = await readQuota(tx, access.tenantId, current.id);
  const change = { access, entity: 'quota', id: row.id, version: row.version } as const;
  const fields = Object.keys(patch);
  await recordChange(tx, {
    ...change,
    kind: 'updated',
    facts: { ...facts(row), fields },
    correlationId: edit.correlationId,
  });
  return row;
}

async function removeQuota(tx: ClientBase, access: Access, edit: Edit): Promise<Outcome> {
  const current = await editable(tx, access, edit);
  if (refused(current)) return current;
  await tx.query('UPDATE sale.quota SET deleted_at = now() WHERE id = $1', [current.id]);
  const change = { access, entity: 'quota', id: current.id, version: current.version } as const;
  await recordChange(tx, {
    ...change,
    kind: 'deleted',
    facts: facts(current),
    correlationId: edit.correlationId,
  });
  return current;
}

function reads(app: App, options: QuotaOptions) {
  app.get(
    '/sales/quotas',
    {
      config: view,
      schema: {
        tags,
        querystring: quotaQuery,
        response: { 200: z.object({ items: z.array(quotaOut) }) },
      },
    },
    async (request) => {
      const access = request.access as Access;
      const scope = scopeFilter(access, VIEW, { columns: QUOTA_SCOPE, firstParameter: 2 });
      const { rows } = await options.pool.query<QuotaRow>(
        `${quotaSelect()} WHERE q.deleted_at IS NULL AND ($1::int IS NULL OR q.period_year = $1)
            AND ${scope.text} ORDER BY q.starts_at, owner_name, q.id LIMIT 500`,
        [request.query.year ?? null, ...scope.values],
      );
      return { items: rows.map(toQuota) };
    },
  );
}

type Request = Parameters<typeof sendDenied>[1];
type Reply = Parameters<typeof sendDenied>[2];

function answer(options: QuotaOptions, request: Request, reply: Reply, outcome: Refusal) {
  if (!outcome.denied) return sendProblem(request, reply, outcome);
  const status = outcome.status as 403 | 404;
  return sendDenied(options.audit, request, reply, { status, action: MANAGE });
}

function create(app: App, options: QuotaOptions) {
  app.post(
    '/sales/quotas',
    { config: manage, schema: { tags, body: quotaCreate, response: { 201: quotaOut } } },
    async (request, reply) => {
      const access = request.access as Access;
      const outcome = await transaction(options.pool, (tx) =>
        createQuota(tx, access, request.body, request.id),
      );
      if (refused(outcome)) return answer(options, request, reply, outcome);
      return reply.code(201).header('etag', '"1"').send(toQuota(outcome));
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
    '/sales/quotas/:id',
    { config: manage, schema: { ...editSchema, body: quotaPatch, response: { 200: quotaOut } } },
    async (request, reply) => {
      const access = request.access as Access;
      const edit = { ...target(request), patch: request.body };
      const outcome = await transaction(options.pool, (tx) => saveQuota(tx, access, edit));
      if (refused(outcome)) return answer(options, request, reply, outcome);
      return reply.header('etag', `"${outcome.version}"`).send(toQuota(outcome));
    },
  );
  app.delete(
    '/sales/quotas/:id',
    { config: manage, schema: { ...editSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const access = request.access as Access;
      const edit = target(request);
      const outcome = await transaction(options.pool, (tx) => removeQuota(tx, access, edit));
      if (refused(outcome)) return answer(options, request, reply, outcome);
      return reply.code(204).send(null);
    },
  );
}

export function quotaRoutes(options: QuotaOptions): FastifyPluginAsyncZod {
  return async (app) => {
    reads(app, options);
    create(app, options);
    changes(app, options);
    territoryRoutes(app, options);
    quotaTeamRoutes(app, options);
    forecastRoutes(app, options);
  };
}
