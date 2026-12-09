// Campaign approval over HTTP (T-325, PRD MKT-005). `POST /campaigns/{id}/submit` (edit scope,
// `If-Match`) sends a draft or rejected campaign to BPM-CAMPAIGN-01 (202; the engine instance
// starts asynchronously); 404 + audit outside scope, 412 stale, 409 CAMPAIGN_NOT_DRAFT. Decisions
// are card moves on the board (campaign-hook.ts). `GET /campaigns/{id}/steps` (view scope, else
// 404 + audit) is the approval and run history with actors and reasons.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { listSteps, submitCampaign } from './campaign-review.ts';
import { findCampaign } from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import { campaignView, ifMatch, toCampaignView, versionOf } from './schemas.ts';

const tags = ['marketing'];
const params = z.object({ id: z.guid() });
const stepView = z.object({
  step: z.string(),
  outcome: z.string(),
  reason: z.string().nullable(),
  actor_id: z.guid().nullable(),
  created_at: z.iso.datetime(),
});

function submitRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params, headers: ifMatch, response: { 202: campaignView } };
    const config = { permission: EDIT } as const;
    app.post('/campaigns/:id/submit', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const input = { id: request.params.id, version: versionOf(request.headers['if-match']) };
      const result = await transaction(options.pool, (tx) => submitCampaign(tx, actor, input));
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result.kind === 'not_draft')
        return sendProblem(request, reply, { status: 409, code: 'CAMPAIGN_NOT_DRAFT' });
      const { row } = result;
      return reply.code(202).header('etag', `"${row.version}"`).send(toCampaignView(row));
    });
  };
}

function stepsRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params, response: { 200: z.object({ items: z.array(stepView) }) } };
    const config = { permission: VIEW } as const;
    app.get('/campaigns/:id/steps', { config, schema }, async (request, reply) => {
      const lookup = { id: request.params.id, permission: VIEW };
      const campaign = await findCampaign(options.pool, request.access as Access, lookup);
      if (!campaign)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const steps = await listSteps(options.pool, campaign.id);
      return { items: steps.map((row) => ({ ...row, created_at: row.created_at.toISOString() })) };
    });
  };
}

export function campaignReviewRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(submitRoute(options));
    await app.register(stepsRoute(options));
  };
}
