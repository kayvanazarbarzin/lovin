// /campaigns and /campaigns/{id}/touchpoints (T-320). A campaign outside the caller's scope (or a
// workspace outside view scope when creating) = 404 + audit; a new campaign outside the create
// scope = 403 + audit; PATCH needs `If-Match` (stale = 412); unknown team/account = 422; a
// campaign sent for approval or approved = 409 CAMPAIGN_LOCKED, its period or team during rework
// = 409 REWORK_FIELD_LOCKED (withdraw it to draft to change them; T-325).
import type { Access } from '@lavin/authz';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  createCampaign,
  findCampaign,
  listCampaigns,
  updateCampaign,
  type CampaignRow,
} from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { CREATE, EDIT, VIEW } from './records.ts';
import {
  campaignCreate,
  campaignPatch,
  campaignView,
  ifMatch,
  toCampaignView,
  versionOf,
} from './schemas.ts';
import { campaignReviewRoutes } from './campaign-review-routes.ts';
import { touchpointRoutes } from './touchpoint-routes.ts';
import { findWorkspace } from './workspaces.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });

const send = (reply: FastifyReply, row: CampaignRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toCampaignView(row));

function readRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const querystring = z.object({ workspace_id: z.guid().optional() });
    const list = {
      tags,
      querystring,
      response: { 200: z.object({ items: z.array(campaignView) }) },
    };
    app.get('/campaigns', { config, schema: list }, async (request) => {
      const rows = await listCampaigns(options.pool, request.access as Access, {
        workspaceId: request.query.workspace_id,
      });
      return { items: rows.map(toCampaignView) };
    });
    const read = { tags, params: idParams, response: { 200: campaignView } };
    app.get('/campaigns/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const row = await findCampaign(options.pool, access, {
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
    const schema = { tags, body: campaignCreate, response: { 201: campaignView } };
    app.post('/campaigns', { config: { permission: CREATE }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: CREATE });
      const { workspace_id: workspaceId, ...fields } = request.body;
      const result = await transaction(options.pool, async (tx) => {
        const workspace = await findWorkspace(tx, actor.access, {
          id: workspaceId,
          permission: VIEW,
        });
        if (!workspace) return { kind: 'missing' } as const;
        return createCampaign(tx, actor, { workspace, fields });
      });
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      if (result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: CREATE });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      return send(reply, result.row, 201);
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
      body: campaignPatch,
      response: { 200: campaignView },
    };
    app.patch('/campaigns/:id', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const input = {
        id: request.params.id,
        version: versionOf(request.headers['if-match']),
        fields: request.body,
      };
      const result = await transaction(options.pool, (tx) => updateCampaign(tx, actor, input));
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      if (result.kind === 'locked')
        return sendProblem(request, reply, { status: 409, code: 'CAMPAIGN_LOCKED' });
      if (result.kind === 'run_locked')
        return sendProblem(request, reply, { status: 409, code: 'REWORK_FIELD_LOCKED' });
      return send(reply, result.row);
    });
  };
}

export function campaignRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
    await app.register(touchpointRoutes(options));
    await app.register(campaignReviewRoutes(options));
  };
}
