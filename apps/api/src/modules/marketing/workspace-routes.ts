// /marketing/workspaces (T-320). Out of scope = 404 + audit; a new workspace in a unit outside the
// create scope = 403 + audit; unknown unit = 422; PATCH needs `If-Match` (stale = 412). ETag = version.
import type { Access } from '@lavin/authz';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { MarketingOptions } from './options.ts';
import { CREATE, EDIT, VIEW } from './records.ts';
import {
  ifMatch,
  toWorkspaceView,
  versionOf,
  workspaceCreate,
  workspacePatch,
  workspaceView,
} from './schemas.ts';
import {
  createWorkspace,
  findWorkspace,
  listWorkspaces,
  unitForCreate,
  updateWorkspace,
  type WorkspaceRow,
} from './workspaces.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });

const send = (reply: FastifyReply, row: WorkspaceRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toWorkspaceView(row));

function readRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const list = { tags, response: { 200: z.object({ items: z.array(workspaceView) }) } };
    app.get('/marketing/workspaces', { config, schema: list }, async (request) => {
      const rows = await listWorkspaces(options.pool, request.access as Access);
      return { items: rows.map(toWorkspaceView) };
    });
    const read = { tags, params: idParams, response: { 200: workspaceView } };
    app.get('/marketing/workspaces/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const row = await findWorkspace(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return send(reply, row);
    });
  };
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, body: workspaceCreate, response: { 201: workspaceView } };
    const config = { permission: CREATE } as const;
    app.post('/marketing/workspaces', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const actorId = access.userId;
      const { business_unit_id: unitId, ...fields } = request.body;
      const unit = actorId
        ? await unitForCreate(options.pool, access, { unitId, ownerId: actorId })
        : 'denied';
      if (unit === 'denied' || !actorId)
        return sendDenied(options.audit, request, reply, { status: 403, action: CREATE });
      if (unit === 'unknown')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_BUSINESS_UNIT' });
      const actor = { access, actorId, correlationId: request.id };
      const row = await transaction(options.pool, (tx) =>
        createWorkspace(tx, actor, { businessUnitId: unitId, fields }),
      );
      return send(reply, row, 201);
    });
  };
}

function patchRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: EDIT } as const;
    const schema = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: workspacePatch,
      response: { 200: workspaceView },
    };
    app.patch('/marketing/workspaces/:id', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const actorId = access.userId;
      if (!actorId) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const actor = { access, actorId, correlationId: request.id };
      const input = {
        id: request.params.id,
        version: versionOf(request.headers['if-match']),
        fields: request.body,
        permission: EDIT,
      };
      const result = await transaction(options.pool, (tx) => updateWorkspace(tx, actor, input));
      if (result.kind === 'missing' || result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      return send(reply, result.row);
    });
  };
}

export function workspaceRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
