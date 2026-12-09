// Content approval over HTTP (T-316). `POST /drafts/{id}/submit` (content.draft.edit, If-Match
// draft version) sends the current version to review: 202 + the review, 409 REVIEW_OPEN when the
// draft already has one, 412 stale, 404 + audit outside the caller's edit scope. Every later move
// is a card transition on the content board (`POST /tasks/{id}/transition`). `GET
// /drafts/{id}/reviews` (content.draft.view) lists the draft's reviews, newest first, with every
// decision, actor and rework reason.
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { EDIT } from './content-record.ts';
import { visibleDraft } from './draft-http.ts';
import { draftParams, ifMatch } from './draft-schema.ts';
import { DRAFT_VIEW, findDraft } from './drafts.ts';
import { currentIsAi } from './ai-copy.ts';
import { listReviews, submitDraft, type ReviewRow, type StepRow } from './review.ts';

const tags = ['content'];
const iso = z.iso.datetime();
const STATUSES = [
  'in_review',
  'in_approval',
  'changes_requested',
  'approved',
  'scheduled',
  'published',
  'exported',
  'superseded',
  'withdrawn',
] as const;
const STEPS = [
  'submit',
  'review',
  'approve',
  'revise',
  'schedule',
  'publish',
  'supersede',
] as const;

const stepView = z.object({
  step: z.enum(STEPS),
  outcome: z.string(),
  reason: z.string().nullable(),
  version_number: z.number().int(),
  actor_id: z.guid(),
  created_at: iso,
});
const reviewView = z.object({
  id: z.guid(),
  draft_id: z.guid(),
  version_number: z.number().int(),
  status: z.enum(STATUSES),
  submitted_by: z.guid(),
  publish_at: iso.nullable(),
  version: z.number().int(),
  created_at: iso,
  updated_at: iso,
});
const reviewList = z.object({ items: z.array(reviewView.extend({ steps: z.array(stepView) })) });

const toReviewView = (row: ReviewRow) => ({
  id: row.id,
  draft_id: row.draft_id,
  version_number: row.version_number,
  status: row.status,
  submitted_by: row.submitted_by,
  publish_at: row.publish_at?.toISOString() ?? null,
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
const toStepView = (row: StepRow) => ({
  step: row.step,
  outcome: row.outcome,
  reason: row.reason,
  version_number: row.version_number,
  actor_id: row.actor_id,
  created_at: row.created_at.toISOString(),
});

type Submitted = { kind: 'missing' | 'stale' | 'open' | 'ai' } | ReviewRow;
type App = Parameters<FastifyPluginAsyncZod>[0];

/** The locked draft's current version goes to review, or why not. */
async function submit(options: ContentDeps, request: FastifyRequest<{ Params: { id: string } }>) {
  const actor = assetActor(request);
  const header = String(request.headers['if-match'] ?? '');
  const expected = Number(header.replace(/\D/g, ''));
  return transaction(options.pool, async (tx): Promise<Submitted> => {
    if (!actor) return { kind: 'missing' };
    const lock = { id: request.params.id, permission: EDIT, lock: true };
    const draft = await findDraft(tx, actor.access, lock);
    if (!draft) return { kind: 'missing' };
    if (Number(draft.version) !== expected) return { kind: 'stale' };
    // T-318: an AI version enters review only once a person saved a version of their own
    if (await currentIsAi(tx, draft)) return { kind: 'ai' };
    return (await submitDraft(tx, actor, draft)) ?? { kind: 'open' };
  });
}

function submitRoute(app: App, options: ContentDeps) {
  const schema = { tags, params: draftParams, headers: ifMatch, response: { 202: reviewView } };
  app.post(
    '/drafts/:id/submit',
    { config: { permission: EDIT }, schema },
    async (request, reply) => {
      const result = await submit(options, request);
      if ('id' in result) return reply.code(202).send(toReviewView(result));
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      const code = result.kind === 'ai' ? 'AI_VERSION_NOT_ACCEPTED' : 'REVIEW_OPEN';
      return sendProblem(request, reply, { status: 409, code });
    },
  );
}

function historyRoute(app: App, options: ContentDeps) {
  const schema = { tags, params: draftParams, response: { 200: reviewList } };
  const config = { permission: DRAFT_VIEW } as const;
  app.get('/drafts/:id/reviews', { config, schema }, async (request, reply) => {
    const draft = await visibleDraft(options.pool, request, request.params.id);
    if (!draft)
      return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
    const reviews = await listReviews(options.pool, draft.id);
    const items = reviews.map((row) => ({
      ...toReviewView(row),
      steps: row.steps.map(toStepView),
    }));
    return { items };
  });
}

export function reviewRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    submitRoute(app, options);
    historyRoute(app, options);
  };
}
