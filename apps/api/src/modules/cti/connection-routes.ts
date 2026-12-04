// PBX connection admin API (T-219, CTI-001, AT-14): list, create, new version, enable, disable; the
// test route is in connection-test-route.ts. AMI accounts are write-only. Out of scope = audited
// 404; creating needs a tenant-wide grant. Only a tested (active) configuration can be enabled.
import { grantsOf, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { recordChange } from './connection-changes.ts';
import { actorOf, lockedConnection, toView, type ConnectionOptions } from './connection-http.ts';
import * as schema from './connection-schema.ts';
import { connectionTestRoute } from './connection-test-route.ts';
import {
  addVersion,
  CONFIGURE,
  createConnection,
  findConnection,
  listConnections,
} from './connections.ts';

async function nameTaken(db: Queryable, input: { tenantId: string; name: string; id?: string }) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM call.pbx_connection WHERE tenant_id = $1 AND name = $2
        AND id IS DISTINCT FROM $3::uuid`,
    [input.tenantId, input.name, input.id ?? null],
  );
  return rowCount === 1;
}

function readAndCreateRoutes(options: ConnectionOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: CONFIGURE } as const;
    const listSchema = { tags: ['cti'], response: { 200: schema.connectionView.array() } };
    app.get('/cti/connections', { config, schema: listSchema }, async (request) =>
      (await listConnections(options.pool, request.access as Access)).map(toView),
    );
    const createSchema = {
      tags: ['cti'],
      body: schema.createBody,
      response: { 201: schema.connectionView },
    };
    app.post('/cti/connections', { config, schema: createSchema }, async (request, reply) => {
      const actor = actorOf(request);
      const tenantWide = grantsOf(request.access as Access, CONFIGURE)?.some((g) => g.length === 0);
      if (!actor || !tenantWide)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const input = { tenantId: actor.access.tenantId, name: request.body.name };
      if (await nameTaken(options.pool, input))
        return sendProblem(request, reply, { status: 409, code: 'NAME_TAKEN' });
      const created = await transaction(options.pool, async (tx) => {
        const id = await createConnection(tx, { actor, kek: options.kek }, request.body);
        return findConnection(tx, { access: actor.access, id });
      });
      if (!created) throw new Error('created PBX connection not readable');
      return reply.code(201).send(toView(created));
    });
  };
}

function updateRoute(options: ConnectionOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['cti'],
      params: schema.idParams,
      body: schema.updateBody,
      response: { 200: schema.connectionView },
    };
    const config = { permission: CONFIGURE } as const;
    app.put('/cti/connections/:id', { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const { name, ...input } = request.body;
      return transaction(options.pool, async (tx) => {
        const connection = await lockedConnection(options, { tx, request, reply });
        if (!connection) return reply;
        const tenantId = connection.tenant_id;
        if (name && name !== connection.name) {
          if (await nameTaken(tx, { tenantId, name, id: connection.id }))
            return sendProblem(request, reply, { status: 409, code: 'NAME_TAKEN' });
          await tx.query('UPDATE call.pbx_connection SET name = $2 WHERE id = $1', [
            connection.id,
            name,
          ]);
        }
        const version = await addVersion(tx, { actor, kek: options.kek, connection }, input);
        if (!version)
          return sendProblem(request, reply, { status: 422, code: 'EVENTS_ACCOUNT_REQUIRED' });
        const updated = await findConnection(tx, { access: actor.access, id: connection.id });
        return toView(updated ?? connection);
      });
    });
  };
}

function switchRoute(options: ConnectionOptions, target: 'enabled' | 'disabled') {
  const plugin: FastifyPluginAsyncZod = async (app) => {
    const routeSchema = {
      tags: ['cti'],
      params: schema.idParams,
      response: { 200: schema.connectionView },
    };
    const config = { permission: CONFIGURE } as const;
    const path = `/cti/connections/:id/${target === 'enabled' ? 'enable' : 'disable'}`;
    app.post(path, { config, schema: routeSchema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      return transaction(options.pool, async (tx) => {
        const connection = await lockedConnection(options, { tx, request, reply });
        if (!connection) return reply;
        if (target === 'enabled' && connection.config_version === 0)
          return sendProblem(request, reply, { status: 409, code: 'NO_ACTIVE_VERSION' });
        const enabled = connection.status !== 'disabled';
        if (enabled !== (target === 'enabled')) {
          const status = target === 'enabled' ? 'disconnected' : 'disabled';
          await tx.query('UPDATE call.pbx_connection SET status = $2 WHERE id = $1', [
            connection.id,
            status,
          ]);
          const version = Math.max(connection.config_version, 1);
          await recordChange(tx, actor, { connection, version, change: target });
        }
        const updated = await findConnection(tx, { access: actor.access, id: connection.id });
        return toView(updated ?? connection);
      });
    });
  };
  return plugin;
}

export function connectionRoutes(options: ConnectionOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readAndCreateRoutes(options));
    await app.register(updateRoute(options));
    await app.register(switchRoute(options, 'enabled'));
    await app.register(switchRoute(options, 'disabled'));
    await app.register(connectionTestRoute(options));
  };
}
