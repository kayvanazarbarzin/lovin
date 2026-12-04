// PUT /cti/connections/{id}/extensions (T-215): the admin sets which user answers which extension
// of a PBX connection; the list replaces the previous one. The connection must be in the caller's
// cti.connection.configure scope (404 otherwise) and every user must be an active user of the tenant.
// GET returns the current list (T-219 admin panel).
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';

const CONFIGURE = 'cti.connection.configure';

const mapping = z.object({
  extension: z.string().regex(/^[0-9A-Za-z*#+_-]{1,32}$/),
  user_id: z.guid(),
});
const body = z.object({
  extensions: z
    .array(mapping)
    .max(1000)
    .refine((items) => new Set(items.map((item) => item.extension)).size === items.length, {
      message: 'duplicate extension',
    }),
});
type Mapping = z.infer<typeof mapping>;

async function lockConnection(tx: PoolClient, access: Access, id: string) {
  const scope = scopeFilter(access, CONFIGURE, {
    columns: { tenant: 'tenant_id', businessUnit: 'business_unit_id' },
    firstParameter: 2,
  });
  const { rowCount } = await tx.query(
    `SELECT 1 FROM call.pbx_connection WHERE id = $1 AND ${scope.text} FOR UPDATE`,
    [id, ...scope.values],
  );
  return rowCount === 1;
}

async function unknownUsers(tx: PoolClient, tenantId: string, items: Mapping[]) {
  const ids = [...new Set(items.map((item) => item.user_id))];
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM orgs.user_profile WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2)`,
    [tenantId, ids],
  );
  const found = new Set(rows.map((row) => row.id));
  return ids.filter((id) => !found.has(id));
}

type Outcome = { status: 'saved' } | { status: 'absent' } | { status: 'unknown'; users: string[] };

async function replaceMappings(
  pool: Pool,
  input: {
    access: Access;
    id: string;
    items: Mapping[];
    actor: { id: string; correlationId: string };
  },
): Promise<Outcome> {
  const { access, id, items } = input;
  return transaction(pool, async (tx): Promise<Outcome> => {
    if (!(await lockConnection(tx, access, id))) return { status: 'absent' };
    const users = await unknownUsers(tx, access.tenantId, items);
    if (users.length > 0) return { status: 'unknown', users };
    await tx.query('DELETE FROM call.agent_extension WHERE connection_id = $1', [id]);
    await tx.query(
      `INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
       SELECT $1, $2, item.extension, item.user_id
         FROM unnest($3::text[], $4::uuid[]) AS item(extension, user_id)`,
      [access.tenantId, id, items.map((i) => i.extension), items.map((i) => i.user_id)],
    );
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: access.userId ? 'user' : 'service',
      actor_id: input.actor.id,
      action: `${CONFIGURE}.extensions`,
      entity_type: 'cti.connection',
      entity_id: id,
      outcome: 'success',
      changes: {},
      correlation_id: input.actor.correlationId,
    });
    return { status: 'saved' };
  });
}

async function readMappings(pool: Pool, access: Access, id: string) {
  const scope = scopeFilter(access, CONFIGURE, {
    columns: { tenant: 'c.tenant_id', businessUnit: 'c.business_unit_id' },
    firstParameter: 2,
  });
  const { rows } = await pool.query<Mapping & { connection_id: string }>(
    `SELECT c.id AS connection_id, e.extension, e.user_id
       FROM call.pbx_connection c
       LEFT JOIN call.agent_extension e ON e.connection_id = c.id
      WHERE c.id = $1 AND ${scope.text} ORDER BY e.extension`,
    [id, ...scope.values],
  );
  if (rows.length === 0) return null;
  return rows.flatMap(({ extension, user_id }) => (extension ? [{ extension, user_id }] : []));
}

function readRoute(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/cti/connections/:id/extensions',
      {
        config: { permission: CONFIGURE },
        schema: { tags: ['cti'], params: z.object({ id: z.guid() }), response: { 200: body } },
      },
      async (request, reply) => {
        const access = request.access as Access;
        const items = await readMappings(options.pool, access, request.params.id);
        if (!items)
          return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
        return { extensions: items };
      },
    );
  };
}

export function extensionRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoute(options));
    const schema = {
      tags: ['cti'],
      params: z.object({ id: z.guid() }),
      body,
      response: { 200: body },
    };
    app.put(
      '/cti/connections/:id/extensions',
      { config: { permission: CONFIGURE }, schema },
      async (request, reply) => {
        const access = request.access as Access;
        const items = request.body.extensions;
        const actor = {
          id: access.userId ?? request.principal?.subject ?? 'unknown',
          correlationId: request.id,
        };
        const input = { access, id: request.params.id, items, actor };
        const outcome = await replaceMappings(options.pool, input);
        if (outcome.status === 'absent')
          return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
        if (outcome.status === 'unknown')
          return sendProblem(request, reply, {
            status: 422,
            code: 'UNKNOWN_USER',
            detail: `unknown users: ${outcome.users.join(', ')}`,
          });
        return { extensions: items };
      },
    );
  };
}
