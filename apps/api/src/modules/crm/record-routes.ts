import { recordIdOf, type CrmEntity } from '@lavin/crm-adapter';
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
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

// Filters (T-539, owner 2026-12-11): exact matches inside the caller's scope; `account_id` lists
// one account's contacts.
const accountList = z.strictObject({
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  owner_id: z.guid().optional(),
});
const contactList = accountList.extend({ account_id: z.guid().optional() });
type ListQuery = z.infer<typeof contactList>;

function listFilters(query: ListQuery) {
  const filters: Record<string, string> = {};
  if (query.owner_id) filters['owner_user_id'] = query.owner_id;
  if (query.account_id) filters['account_id'] = query.account_id;
  return filters;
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
        querystring: (kind === CONTACTS ? contactList : accountList) as typeof contactList,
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
    (request, reply) => createRecord(options, { request, reply, kind, input: request.body }),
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
    (request, reply) =>
      patchRecord(options, {
        request,
        reply,
        kind,
        id: request.params.id,
        ifMatch: request.headers['if-match'],
        input: request.body,
      }),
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
