import { recordIdOf, type CrmEntity } from '@lavin/crm-adapter';
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { checkAccount, DEFAULT_COUNTRY } from './accounts.ts';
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
const accountList = baseList.extend({
  customer_type: KEY,
  tier: KEY,
  industry: KEY,
  province: KEY,
});
const contactList = baseList.extend({ account_id: z.guid().optional() });
type ListQuery = z.infer<typeof accountList> & z.infer<typeof contactList>;

function listFilters(query: ListQuery) {
  const { cursor: _cursor, limit: _limit, q: _q, owner_id: ownerId, ...exact } = query;
  const filters: Record<string, string> = {};
  if (ownerId) filters['owner_user_id'] = ownerId;
  for (const [field, value] of Object.entries(exact)) if (value) filters[field] = value;
  return filters;
}

/** 422 when an account change breaks the tenant's lists or the address rules (T-536). */
async function accountRefused(
  options: CrmOptions,
  exchange: { request: FastifyRequest; reply: FastifyReply; kind: RecordKind; id?: string },
) {
  if (exchange.kind !== ACCOUNTS) return null;
  const { request } = exchange;
  const input = request.body as Record<string, unknown>;
  const code = await checkAccount(options, request.access as Access, input, exchange.id);
  return code ? sendProblem(request, exchange.reply, { status: 422, code }) : null;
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
    async (request) => {
      const access = request.access as Access;
      const page = await options.crm.list(access, kind.entity, {
        limit: request.query.limit,
        sort: 'createdAt DESC',
        filters: listFilters(request.query),
        ...(request.query.q ? { text: request.query.q } : {}),
        ...(request.query.cursor ? { cursor: request.query.cursor } : {}),
      });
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
      const refused = await accountRefused(options, { request, reply, kind });
      if (refused) return refused;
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
      const refused = await accountRefused(options, {
        request,
        reply,
        kind,
        id: request.params.id,
      });
      if (refused) return refused;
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
