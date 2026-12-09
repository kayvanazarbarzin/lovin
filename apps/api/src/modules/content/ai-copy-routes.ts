// AI ideas and copy variants over HTTP (T-318, PRD CNT-004/005): `POST /briefs/{id}/ideas/generate`
// adds ideas to the inbox, `POST /drafts/{id}/variants` adds versions to a draft the caller may
// edit; both need content.draft.create. Hidden brief/draft = 404 + audit; no approved Brand Core =
// 422; a draft with an open review = 409 REVIEW_OPEN (a variant must never enter review on its
// own); no AI gateway = 503 AI_NOT_CONFIGURED; gateway refusals pass through (503 prompt not
// active, 502 failed). Every stored piece carries `ai` provenance; guard removals are returned.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  COPY_PROMPTS,
  GatewayError,
  generateCopy,
  type CopyDeps,
  type GeneratedCopy,
} from '../ai/index.ts';
import {
  aiMeta,
  approvedCore,
  brandSources,
  brandText,
  ideaLines,
  storeIdeas,
  storeVariants,
  variantBody,
  type ApprovedCore,
} from './ai-copy.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { findBrief, type BriefRow } from './briefs.ts';
import { CREATE, EDIT } from './content-record.ts';
import { aiMetaView } from './draft-schema.ts';
import { findDraft, findVersion, type DraftRow } from './drafts.ts';
import { findOpenReview } from './review.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['content'];
const idParams = z.object({ id: z.guid() });
const removed = z.object({ uncited_claim: z.number().int(), forbidden_word: z.number().int() });
const ideasGenerated = z.object({
  items: z.array(
    z.object({
      id: z.guid(),
      body: z.string(),
      duplicate_of_id: z.guid().nullable(),
      ai: aiMetaView,
    }),
  ),
  flags: z.array(z.string()),
  removed,
  trace_id: z.guid(),
});
const variantsGenerated = z.object({
  draft_id: z.guid(),
  current_version: z.number().int(),
  versions: z.array(z.object({ number: z.number().int(), ai: aiMetaView })),
  /** Variants the guard emptied: nothing stored for them. */
  skipped: z.array(z.object({ flags: z.array(z.string()), removed, trace_id: z.guid() })),
});

type Ready = { core: ApprovedCore; deps: CopyDeps } | { status: 422 | 503; code: string };

async function readiness(options: ContentDeps, brandId: string): Promise<Ready> {
  if (!options.gateway || !options.embed) return { status: 503, code: 'AI_NOT_CONFIGURED' };
  const core = await approvedCore(options.pool, brandId);
  if (!core) return { status: 422, code: 'NO_APPROVED_BRAND_CORE' };
  return { core, deps: { pool: options.pool, gateway: options.gateway, embed: options.embed } };
}

const copyRequest = (
  core: ApprovedCore,
  input: { promptKey: string; query: string; task: string },
) => ({
  ...input,
  brand: brandText(core),
  brandSources: brandSources(core),
  forbidden: core.sections.words.forbidden,
});

const briefText = (brief: BriefRow) =>
  [
    `title: ${brief.title}`,
    `goal: ${brief.goal}`,
    `audience: ${brief.audience}`,
    `channel: ${brief.channel}`,
    `format: ${brief.format}`,
    `constraints: ${brief.constraints}`,
  ].join('\n');

/** Runs `work`; a gateway refusal is answered with its status and code. */
async function guarded<T>(request: FastifyRequest, reply: FastifyReply, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    await sendProblem(request, reply, { status: error.status, code: error.code });
    return undefined;
  }
}

type Prepared = Extract<Ready, { core: ApprovedCore }>;

const ideaCopy = (ready: Prepared, actor: Actor, brief: BriefRow, count: number) =>
  generateCopy(ready.deps, actor.access, {
    ...copyRequest(ready.core, {
      promptKey: COPY_PROMPTS.ideas,
      query: briefText(brief),
      task: `Write exactly ${count} short content ideas for this brief, one per line, without numbering.\n${briefText(brief)}`,
    }),
    correlationId: actor.correlationId,
  });

async function ideas(app: App, options: ContentDeps) {
  const body = z.strictObject({ count: z.int().min(1).max(5).default(3) });
  const schema = { tags, params: idParams, body, response: { 201: ideasGenerated } };
  app.post(
    '/briefs/:id/ideas/generate',
    { config: { permission: CREATE }, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const brief =
        actor &&
        (await findBrief(options.pool, actor.access, {
          id: request.params.id,
          permission: CREATE,
        }));
      if (!actor || !brief)
        return sendDenied(options.audit, request, reply, { status: 404, action: CREATE });
      const ready = await readiness(options, brief.brand_id);
      if (!('core' in ready)) return sendProblem(request, reply, ready);
      const { count } = request.body;
      const copy = await guarded(request, reply, () => ideaCopy(ready, actor, brief, count));
      if (!copy) return reply;
      const lines = ideaLines(copy.text, count).map((line) => ({
        body: line,
        ai: aiMeta(copy, ready.core, line),
      }));
      const items = await transaction(options.pool, (tx) =>
        storeIdeas(tx, actor, { brief, lines, embed: options.embed }),
      );
      return reply
        .code(201)
        .send({ items, flags: copy.flags, removed: copy.removed, trace_id: copy.traceId });
    },
  );
}

const blocksText = (blocks: { text: string }[]) => blocks.map((block) => block.text).join('\n\n');

async function variantCopies(input: {
  ready: Extract<Ready, { core: ApprovedCore }>;
  actor: Actor;
  draft: DraftRow;
  current: string;
  count: number;
}) {
  const copies = [];
  for (let index = 1; index <= input.count; index++) {
    const task = [
      `Write variant ${index} of ${input.count} of this ${input.draft.format} with a different angle.`,
      'Plain paragraphs separated by a blank line; no headings, lists or markdown.',
      `title: ${input.draft.title}`,
      `current text:\n${input.current}`,
    ].join('\n');
    copies.push(
      await generateCopy(input.ready.deps, input.actor.access, {
        ...copyRequest(input.ready.core, {
          promptKey: COPY_PROMPTS.variants,
          query: `${input.draft.title}\n${input.current}`,
          task,
        }),
        correlationId: input.actor.correlationId,
      }),
    );
  }
  return copies;
}

/** Non-empty variants as versions of the draft, unless a review opened meanwhile (null). */
function storeKept(
  options: ContentDeps,
  actor: Actor,
  input: { lookup: { id: string; permission: string }; ready: Prepared; copies: GeneratedCopy[] },
) {
  return transaction(options.pool, async (tx) => {
    const locked = await findDraft(tx, actor.access, { ...input.lookup, lock: true });
    if (!locked || (await findOpenReview(tx, locked.id))) return null;
    const items = input.copies
      .filter((copy) => copy.text)
      .map((copy) => ({
        body: variantBody(copy.text),
        ai: aiMeta(copy, input.ready.core, copy.text),
      }));
    return { ...(await storeVariants(tx, actor, { draft: locked, variants: items })), items };
  });
}

async function variants(app: App, options: ContentDeps) {
  const body = z.strictObject({ count: z.int().min(1).max(3).default(1) });
  const schema = { tags, params: idParams, body, response: { 201: variantsGenerated } };
  app.post(
    '/drafts/:id/variants',
    { config: { permission: CREATE }, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const lookup = { id: request.params.id, permission: EDIT };
      const draft = actor && (await findDraft(options.pool, actor.access, lookup));
      if (!actor || !draft)
        return sendDenied(options.audit, request, reply, { status: 404, action: CREATE });
      if (await findOpenReview(options.pool, draft.id))
        return sendProblem(request, reply, { status: 409, code: 'REVIEW_OPEN' });
      const ready = await readiness(options, draft.brand_id);
      if (!('core' in ready)) return sendProblem(request, reply, ready);
      const version = await findVersion(options.pool, draft.id, draft.current_version);
      const current = blocksText(version?.body.blocks ?? []);
      const copies = await guarded(request, reply, () =>
        variantCopies({ ready, actor, draft, current, count: request.body.count }),
      );
      if (!copies) return reply;
      const stored = await storeKept(options, actor, { lookup, ready, copies });
      if (!stored) return sendProblem(request, reply, { status: 409, code: 'REVIEW_OPEN' });
      return reply.code(201).send({
        draft_id: draft.id,
        current_version: stored.draft.current_version,
        versions: stored.items.map((item, index) => ({
          number: stored.numbers[index] ?? 0,
          ai: item.ai,
        })),
        skipped: copies
          .filter((copy) => !copy.text)
          .map((copy) => ({ flags: copy.flags, removed: copy.removed, trace_id: copy.traceId })),
      });
    },
  );
}

export function aiCopyRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await ideas(app, options);
    await variants(app, options);
  };
}
