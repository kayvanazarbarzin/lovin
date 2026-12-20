import { recordIdOf, type CrmEntity } from '@lavin/crm-adapter';
import { hasPermission, type Access } from '@lavin/authz';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { checkAccount, DEFAULT_COUNTRY } from './accounts.ts';
import { cursor, groupAccountPage } from './group-accounts.ts';
import { idParams, ifMatch } from './schema.ts';
import type { CrmOptions } from './options.ts';
import {
  ACCOUNTS,
  CONTACTS,
  absent,
  createRecord,
  patchRecord,
  recordSchemas,
  toRecord,
  type RecordKind,
} from './records.ts';

// Filters: exact matches inside the caller's scope (T-539, owner 2026-12-11); `account_id` lists
// one account's contacts; accounts filter by classification keys and province (T-536).
const baseList = z.strictObject({
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  owner_id: z.guid().optional(),
});
const KEY = z
  .string()
  .regex(/^[a-z0-9_]{1,40}$/)
  .optional();
// `group` (T-537) lists a customer group's members from the account projection instead.
const accountList = baseList.extend({
  customer_type: KEY,
  tier: KEY,
  industry: KEY,
  province: KEY,
  group: KEY,
});
const contactList = baseList.extend({ account_id: z.guid().optional() });
type ListQuery = z.infer<typeof accountList> & z.infer<typeof contactList>;

function exactFilters(query: ListQuery) {
  const { cursor: _c, limit: _l, q: _q, owner_id: _o, group: _g, ...exact } = query;
  const filters: Record<string, string> = {};
  for (const [field, value] of Object.entries(exact)) if (value) filters[field] = value;
  return filters;
}

function listFilters(query: ListQuery) {
  const filters = exactFilters(query);
  if (query.owner_id) filters['owner_user_id'] = query.owner_id;
  return filters;
}

/** One page of a customer group's members; null when the cursor or the group is unknown. */
async function groupPage(options: CrmOptions, access: Access, query: ListQuery) {
  const after = cursor.decode(query.cursor, 2);
  if (query.cursor && !after) return null;
  const { rows } = await options.pool.query<{ id: string }>(
    'SELECT id FROM sale.customer_group WHERE tenant_id = $1 AND key = $2 AND deleted_at IS NULL',
    [access.tenantId, query.group],
  );
  if (!rows[0]) return { items: [], nextCursor: null };
  return groupAccountPage(options.pool, access, {
    groupId: rows[0].id,
    limit: query.limit,
    after,
    exact: exactFilters(query),
    ownerId: query.owner_id,
    text: query.q,
  });
}

async function listPage(options: CrmOptions, access: Access, kind: RecordKind, query: ListQuery) {
  if (kind === ACCOUNTS && query.group) return groupPage(options, access, query);
  return options.crm.list(access, kind.entity, {
    limit: query.limit,
    sort: 'createdAt DESC',
    filters: listFilters(query),
    ...(query.q ? { text: query.q } : {}),
    ...(query.cursor ? { cursor: query.cursor } : {}),
  });
}

/**
 * The 422 code of an account change that breaks the tenant's lists or the address rules (T-536).
 * It returns the code, not the sent reply: a reply is thenable, so awaiting it gave `undefined`
 * and the refused change was written after the 422 (fixed in T-581).
 */
async function accountProblemOf(
  options: CrmOptions,
  exchange: { request: FastifyRequest; kind: RecordKind; id?: string },
) {
  if (exchange.kind !== ACCOUNTS) return null;
  const { request } = exchange;
  const input = request.body as Record<string, unknown>;
  return checkAccount(options, request.access as Access, input, exchange.id);
}

function permission(kind: RecordKind, action: 'view' | 'create' | 'edit') {
  return `crm.${kind.entity}.${action}` as const;
}

async function getRecord(options: CrmOptions, access: Access, entity: CrmEntity, id: string) {
  const recordId = recordIdOf(access.tenantId, entity, id);
  return recordId ? options.crm.get(access, entity, recordId) : null;
}

function registerList(
  app: Parameters<FastifyPluginAsyncZod>[0],
  options: CrmOptions,
  kind: RecordKind,
) {
  const schemas = recordSchemas(kind);
  app.get(
    kind.path,
    {
      config: { permission: permission(kind, 'view') },
      schema: {
        tags: ['crm'],
        // Typed as the contact query; accounts refuse `account_id` (strict object).
        querystring: (kind === CONTACTS ? contactList : accountList) as typeof baseList &
          typeof accountList &
          typeof contactList,
        response: {
          200: z.object({ items: z.array(schemas.out), next_cursor: z.string().nullable() }),
        },
      },
    },
    async (request, reply) => {
      const access = request.access as Access;
      if (request.query.group && !hasPermission(access, 'crm.group.view'))
        return sendDenied(options.audit, request, reply, { status: 403, action: 'crm.group.view' });
      const page = await listPage(options, access, kind, request.query);
      if (!page) return sendProblem(request, reply, { status: 400, code: 'INVALID_CURSOR' });
      return {
        items: page.items.map((record) => toRecord(kind, access, record)),
        next_cursor: page.nextCursor,
      };
    },
  );
}

function registerRead(
  app: Parameters<FastifyPluginAsyncZod>[0],
  options: CrmOptions,
  kind: RecordKind,
) {
  const schemas = recordSchemas(kind);
  app.get(
    `${kind.path}/:id`,
    {
      config: { permission: permission(kind, 'view') },
      schema: { tags: ['crm'], params: idParams, response: { 200: schemas.out } },
    },
    async (request, reply) => {
      const access = request.access as Access;
      const record = await getRecord(options, access, kind.entity, request.params.id);
      if (!record) return absent(options, { request, reply }, permission(kind, 'view'));
      return reply.header('etag', `"${record.revision}"`).send(toRecord(kind, access, record));
    },
  );
}

function registerCreate(
  app: Parameters<FastifyPluginAsyncZod>[0],
  options: CrmOptions,
  kind: RecordKind,
) {
  const schemas = recordSchemas(kind);
  app.post(
    kind.path,
    {
      config: { permission: permission(kind, 'create') },
      schema: { tags: ['crm'], body: schemas.create, response: { 201: schemas.out } },
    },
    async (request, reply) => {
      const code = await accountProblemOf(options, { request, kind });
      if (code) return sendProblem(request, reply, { status: 422, code });
      const input =
        kind === ACCOUNTS ? { country: DEFAULT_COUNTRY, ...request.body } : request.body;
      return createRecord(options, { request, reply, kind, input });
    },
  );
}

function registerPatch(
  app: Parameters<FastifyPluginAsyncZod>[0],
  options: CrmOptions,
  kind: RecordKind,
) {
  const schemas = recordSchemas(kind);
  app.patch(
    `${kind.path}/:id`,
    {
      config: { permission: permission(kind, 'edit') },
      schema: {
        tags: ['crm'],
        params: idParams,
        headers: ifMatch,
        body: schemas.patch,
        response: { 200: schemas.out },
      },
    },
    async (request, reply) => {
      const code = await accountProblemOf(options, { request, kind, id: request.params.id });
      if (code) return sendProblem(request, reply, { status: 422, code });
      return patchRecord(options, {
        request,
        reply,
        kind,
        id: request.params.id,
        ifMatch: request.headers['if-match'],
        input: request.body,
      });
    },
  );
}

export function recordRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    for (const kind of [CONTACTS, ACCOUNTS]) {
      registerList(app, options, kind);
      registerRead(app, options, kind);
      registerCreate(app, options, kind);
      registerPatch(app, options, kind);
    }
  };
}
