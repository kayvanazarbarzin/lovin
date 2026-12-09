// Batch production (PRD CNT-010, T-323): `POST /drafts/batch` (content.draft.create) turns chosen
// ideas into drafts for one campaign, all in one transaction. Each draft takes its idea's brand,
// brief and text (one block; title = the text's first line, at most 200 characters) and keeps the
// idea (origin) and the campaign. Every idea must be visible to the caller and its brand in the
// caller's create scope, else nothing is made (404 + audit); the campaign must be visible to the
// caller (marketing.campaign.view, checked by marketing through `campaigns`) else 422
// UNKNOWN_CAMPAIGN; 503 when the composition root did not wire marketing.
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { findBrand } from './brands.ts';
import { CREATE, READ } from './content-record.ts';
import { FORMATS } from './draft-body.ts';
import { draftView, toDraftView } from './draft-schema.ts';
import { createDraft, type DraftRow } from './drafts.ts';
import { findIdea, type IdeaRow } from './ideas.ts';

const MAX_IDEAS = 50;
const body = z.strictObject({
  campaign_id: z.guid(),
  format: z.enum(FORMATS),
  idea_ids: z
    .array(z.guid())
    .min(1)
    .max(MAX_IDEAS)
    .refine((ids) => new Set(ids).size === ids.length, 'ideas must be distinct'),
});
type Batch = z.infer<typeof body>;

/** First non-empty line of the idea, at most 200 characters. */
export function titleOf(text: string) {
  const line = text.split(/\r?\n/u).find((part) => part.trim().length > 0) ?? text;
  return [...normalizePersian(line).trim()].slice(0, 200).join('');
}

/** Each idea with its brand, or null when one is hidden or its brand is outside create scope. */
async function sources(tx: ClientBase, actor: Actor, ideaIds: string[]) {
  const found: { idea: IdeaRow; brand: { id: string; business_unit_id: string } }[] = [];
  for (const id of ideaIds) {
    const idea = await findIdea(tx, actor.access, { id, permission: READ });
    const brand =
      idea && (await findBrand(tx, actor.access, { id: idea.brand_id, permission: CREATE }));
    if (!idea || !brand) return null;
    found.push({ idea, brand });
  }
  return found;
}

async function makeDrafts(tx: ClientBase, actor: Actor, batch: Batch) {
  const found = await sources(tx, actor, batch.idea_ids);
  if (!found) return null;
  const made: DraftRow[] = [];
  for (const { idea, brand } of found) {
    const { draft } = await createDraft(tx, actor, {
      brand,
      briefId: idea.brief_id,
      format: batch.format,
      title: titleOf(idea.body),
      body: { blocks: [{ type: 'paragraph', dir: 'auto', text: idea.body, asset_id: null }] },
      origin: { campaignId: batch.campaign_id, ideaId: idea.id },
    });
    made.push(draft);
  }
  return made;
}

export function batchRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 201: z.object({ items: z.array(draftView) }) };
    const schema = { tags: ['content'], body, response };
    app.post(
      '/drafts/batch',
      { config: { permission: CREATE }, schema },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor) return sendDenied(deps.audit, request, reply, { status: 404, action: CREATE });
        if (!deps.campaigns)
          return sendProblem(request, reply, { status: 503, code: 'MARKETING_UNAVAILABLE' });
        if (!(await deps.campaigns(deps.pool, actor.access, request.body.campaign_id)))
          return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_CAMPAIGN' });
        const made = await transaction(deps.pool, (tx) => makeDrafts(tx, actor, request.body));
        if (!made) return sendDenied(deps.audit, request, reply, { status: 404, action: CREATE });
        return reply.code(201).send({ items: made.map(toDraftView) });
      },
    );
  };
}
