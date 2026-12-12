// POST /brands/{id}/core/voice-suggestion (T-527, AI-009): the local model reads the brand's
// approved Brand Core and proposes a sharper tone, personality and calls to action (prompt
// `content.brand_voice`, served only while a version is active — released through the EVAL gate).
// The proposal is saved as the brand's next draft core version, marked with its provenance; it
// changes nothing until a second person approves it (T-312). Needs `content.brand.manage`.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { GatewayError, generatePlan, PLAN_PROMPTS, type PlanLine } from '../ai/index.ts';
import { aiMeta, approvedCore, brandSources, brandText, type ApprovedCore } from './ai-copy.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { findBrand, MANAGE } from './brands.ts';
import { saveCoreVersion } from './core.ts';
import { toView, versionView } from './core-routes.ts';
import type { CoreSections } from './core-sections.ts';

const MAX_CTAS = 3;
const TASK =
  'Suggest a clearer, more consistent brand voice for this Brand Core, in its language. Write one ' +
  'item per line, exactly as: field | text — where field is tone, personality or cta (at most ' +
  `${MAX_CTAS} cta lines). Keep the pillars, red lines and forbidden words.`;

/** The core's sections with the suggested ones; null when the model suggested nothing usable. */
export function voiceSections(core: CoreSections, lines: PlanLine[]) {
  const value = (field: string) =>
    lines
      .find((line) => line.fields[0]?.toLowerCase() === field && line.copy.text.trim())
      ?.copy.text.trim();
  const ctas = lines
    .filter((line) => line.fields[0]?.toLowerCase() === 'cta' && line.copy.text.trim())
    .map((line) => line.copy.text.trim())
    .slice(0, MAX_CTAS);
  const tone = value('tone');
  const personality = value('personality');
  if (!tone && !personality && ctas.length === 0) return null;
  return {
    ...core,
    tone: tone ?? core.tone,
    personality: personality ?? core.personality,
    ctas: ctas.length > 0 ? ctas : core.ctas,
  };
}

async function suggestVoice(
  options: ContentDeps & { gateway: NonNullable<ContentDeps['gateway']> },
  actor: Actor,
  core: ApprovedCore,
) {
  if (!options.embed) return null;
  const deps = { pool: options.pool, gateway: options.gateway, embed: options.embed };
  const answer = await generatePlan(deps, actor.access, {
    promptKey: PLAN_PROMPTS.brandVoice,
    brand: brandText(core),
    brandSources: brandSources(core),
    forbidden: core.sections.words.forbidden,
    query: `${core.sections.value_proposition}\n${core.sections.tone}`,
    task: TASK,
    correlationId: actor.correlationId,
  });
  const sections = voiceSections(core.sections, answer.lines);
  const text = answer.lines.map((line) => line.copy.text).join('\n');
  const removed = {
    uncited_claim: answer.lines.reduce((sum, line) => sum + line.copy.removed.uncited_claim, 0),
    forbidden_word: answer.lines.reduce((sum, line) => sum + line.copy.removed.forbidden_word, 0),
  };
  const ai = aiMeta({ ...answer, text, removed }, core, text);
  return sections && { sections, ai };
}

type Request = FastifyRequest<{ Params: { id: string } }>;

async function handle(options: ContentDeps, request: Request, reply: FastifyReply) {
  const actor = assetActor(request);
  const brand =
    actor &&
    (await findBrand(options.pool, actor.access, { id: request.params.id, permission: MANAGE }));
  if (!actor || !brand)
    return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
  const gateway = options.gateway;
  if (!gateway || !options.embed)
    return sendProblem(request, reply, { status: 503, code: 'AI_NOT_CONFIGURED' });
  const core = await approvedCore(options.pool, brand.id);
  if (!core) return sendProblem(request, reply, { status: 422, code: 'NO_APPROVED_BRAND_CORE' });
  const suggestion = await suggestVoice({ ...options, gateway }, actor, core);
  if (!suggestion)
    return sendProblem(request, reply, { status: 422, code: 'NO_USABLE_SUGGESTION' });
  const saved = await transaction(options.pool, async (tx) => {
    const result = await saveCoreVersion(tx, actor, {
      brandId: brand.id,
      sections: suggestion.sections,
    });
    if (result.kind !== 'done') return null;
    await tx.query('UPDATE cntn.brand_core_version SET ai = $2 WHERE id = $1', [
      result.version.id,
      suggestion.ai,
    ]);
    return { ...result.version, ai: suggestion.ai };
  });
  if (!saved) return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
  return reply.code(201).send(toView(saved));
}

/** Off by default (T-501, PRD §4); the campaign suggestions in `marketing` share the flag. */
const FEATURE = 'feature.ai.suggestions' as const;

export function voiceSuggestRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['content'],
      params: z.object({ id: z.guid() }),
      response: { 201: versionView },
    };
    app.post(
      '/brands/:id/core/voice-suggestion',
      { config: { permission: MANAGE, feature: FEATURE }, schema },
      async (request, reply) => {
        try {
          return await handle(options, request, reply);
        } catch (error) {
          if (!(error instanceof GatewayError)) throw error;
          return sendProblem(request, reply, { status: error.status, code: error.code });
        }
      },
    );
  };
}
