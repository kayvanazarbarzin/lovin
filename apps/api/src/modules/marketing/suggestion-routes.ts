// /campaigns/{id}/suggestions (T-527, AI-009). POST asks the local model for a plan from the brief,
// the brand's approved Brand Core and the unit's past results, and stores the usable steps as a
// draft with provenance (prompt `marketing.campaign_plan`, which the gateway serves only while a
// version is active — released through the EVAL gate). GET lists them; accept/reject decide one.
// Campaign out of edit scope (view, for GET) or brand out of draft-create scope = 404 + audit;
// plan no longer editable = 409 CAMPAIGN_LOCKED; decided = 409 SUGGESTION_DECIDED; no gateway =
// 503 AI_NOT_CONFIGURED; gateway refusals pass through; no usable step = 422 NO_USABLE_STEPS.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { GatewayError, generatePlan, PLAN_PROMPTS } from '../ai/index.ts';
import { campaignBrand, type CampaignBrand } from '../content/index.ts';
import { EDITABLE, findCampaign, type CampaignRow } from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW, type Actor } from './records.ts';
import { listSegments } from './segments.ts';
import { decide, type Decision } from './suggestion-accept.ts';
import { suggestionView, toSuggestionView } from './suggestion-schema.ts';
import {
  insertSuggestion,
  listSuggestions,
  pastResults,
  periodDays,
  planTask,
  stepsOf,
} from './suggestions.ts';

const tags = ['marketing'];
const path = '/campaigns/:id/suggestions';
/** Off by default (T-501, PRD §4): the routes answer 404 `FEATURE_DISABLED` until a tenant turns it on. */
const FEATURE = 'feature.ai.suggestions' as const;
const idParams = z.object({ id: z.guid() });
const itemParams = z.object({ id: z.guid(), suggestionId: z.guid() });
const createBody = z.strictObject({
  brand_id: z.guid(),
  brief: z.string().trim().min(1).max(2000).transform(normalizePersian),
});
const decided = z.object({
  suggestion: suggestionView,
  touchpoint_ids: z.array(z.guid()),
  draft_ids: z.array(z.guid()),
});

async function plan(
  options: MarketingOptions & { ai: NonNullable<MarketingOptions['ai']> },
  actor: Actor,
  input: { campaign: CampaignRow; brand: CampaignBrand; brief: string },
) {
  const segments = (await listSegments(options.pool, actor.access, VIEW))
    .filter((segment) => segment.business_unit_id === input.campaign.business_unit_id)
    .slice(0, 20)
    .map((segment) => ({
      version_id: segment.version_id,
      name: segment.name,
      channel: segment.channel,
    }));
  const results = await pastResults(options.pool, {
    tenantId: actor.access.tenantId,
    unitId: input.campaign.business_unit_id,
  });
  const task = planTask({ campaign: input.campaign, brief: input.brief, segments, results });
  const answer = await generatePlan({ pool: options.pool, ...options.ai }, actor.access, {
    promptKey: PLAN_PROMPTS.campaign,
    brand: input.brand.text,
    brandSources: input.brand.sources,
    forbidden: input.brand.forbidden,
    query: `${input.campaign.objective}\n${input.brief}`,
    task,
    correlationId: actor.correlationId,
  });
  return { answer, steps: stepsOf(answer.lines, { days: periodDays(input.campaign), segments }) };
}

type Request = FastifyRequest<{ Params: { id: string }; Body: z.infer<typeof createBody> }>;

async function suggest(options: MarketingOptions, request: Request, reply: FastifyReply) {
  const actor = actorOf(request);
  const campaign =
    actor &&
    (await findCampaign(options.pool, actor.access, { id: request.params.id, permission: EDIT }));
  const brand =
    campaign && (await campaignBrand(options.pool, actor.access, request.body.brand_id));
  if (!actor || !campaign || !brand || brand === 'missing')
    return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
  if (!EDITABLE.has(campaign.status))
    return sendProblem(request, reply, { status: 409, code: 'CAMPAIGN_LOCKED' });
  if (brand === 'no_core')
    return sendProblem(request, reply, { status: 422, code: 'NO_APPROVED_BRAND_CORE' });
  const ai = options.ai;
  if (!ai) return sendProblem(request, reply, { status: 503, code: 'AI_NOT_CONFIGURED' });
  const brief = request.body.brief;
  const { answer, steps } = await plan({ ...options, ai }, actor, { campaign, brand, brief });
  if (steps.length === 0)
    return sendProblem(request, reply, { status: 422, code: 'NO_USABLE_STEPS' });
  const row = await insertSuggestion(options.pool, {
    ...{ tenantId: actor.access.tenantId, campaign, brandId: brand.brand.id, brief, steps },
    createdBy: actor.actorId,
    ai: {
      ...{ prompt_key: answer.promptKey, prompt_version: answer.promptVersion },
      ...{ model_version: answer.modelVersion, trace_id: answer.traceId },
      ...{ brand_core_version_id: brand.core.id, brand_core_version: brand.core.number },
      ...{ sources: answer.sources, flags: answer.flags },
      removed: {
        uncited_claim: answer.lines.reduce((sum, line) => sum + line.copy.removed.uncited_claim, 0),
        forbidden_word: answer.lines.reduce(
          (sum, line) => sum + line.copy.removed.forbidden_word,
          0,
        ),
      },
    },
  });
  return reply.code(201).send(toSuggestionView(row));
}

function createRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params: idParams, body: createBody, response: { 201: suggestionView } };
    const write = { permission: EDIT, feature: FEATURE } as const;
    app.post(path, { config: write, schema }, async (request, reply) => {
      try {
        return await suggest(options, request, reply);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return sendProblem(request, reply, { status: error.status, code: error.code });
      }
    });
    const list = {
      tags,
      params: idParams,
      response: { 200: z.object({ items: z.array(suggestionView) }) },
    };
    const read = { permission: VIEW, feature: FEATURE } as const;
    app.get(path, { config: read, schema: list }, async (request, reply) => {
      const actor = actorOf(request);
      const id = request.params.id;
      const campaign =
        actor && (await findCampaign(options.pool, actor.access, { id, permission: VIEW }));
      if (!campaign)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const rows = await listSuggestions(options.pool, campaign.id);
      return reply.send({ items: rows.map(toSuggestionView) });
    });
  };
}

const PROBLEMS = {
  locked: { status: 409, code: 'CAMPAIGN_LOCKED' },
  already_decided: { status: 409, code: 'SUGGESTION_DECIDED' },
} as const;

function decideRoute(
  options: MarketingOptions,
  status: 'accepted' | 'rejected',
): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params: itemParams, response: { 200: decided } };
    const url = `${path}/:suggestionId/${status === 'accepted' ? 'accept' : 'reject'}`;
    const config = { permission: EDIT, feature: FEATURE } as const;
    app.post(url, { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      const input = { campaignId: request.params.id, id: request.params.suggestionId, status };
      const result: Decision = actor
        ? await transaction(options.pool, (tx) => decide(tx, actor, input))
        : { kind: 'missing' };
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      if (result.kind !== 'decided') return sendProblem(request, reply, PROBLEMS[result.kind]);
      const { row, touchpointIds, draftIds } = result;
      return {
        suggestion: toSuggestionView(row),
        touchpoint_ids: touchpointIds,
        draft_ids: draftIds,
      };
    });
  };
}

export function suggestionRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoutes(options));
    await app.register(decideRoute(options, 'accepted'));
    await app.register(decideRoute(options, 'rejected'));
  };
}
