// Scheduling and calendar moves of a publication (PRD MKT-004, T-323). `POST /drafts/{id}/schedule`
// (content.draft.publish, `If-Match` = the open review's version) with `publish_at`: an approved
// review is scheduled (schedule step → `scheduled`); a scheduled one is moved — `rescheduled` when
// neither time is inside the freeze window, else `reapproval` back to brand/legal approval with the
// requested time. Each is the content card's BPM transition through the tasks module, never a
// direct write: the card must be in the caller's task scope (else 404 + audit), the content hook's
// rules apply and the engine must accept. 409 NOT_SCHEDULABLE (no approved or scheduled review),
// CARD_NOT_READY (card not on the board yet), NO_COLUMN_FOR_OUTCOME (the board lacks the outcome
// column), TRANSITION_REJECTED (+ reason); 412 stale; 422 FORM_INVALID; 503 without the engine.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { moveOpenCard, type BpmEngine, type OutcomeMoveResult } from '../tasks/index.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { draftParams, ifMatch } from './draft-schema.ts';
import { findDraft } from './drafts.ts';
import { reviewHook } from './review-hook.ts';
import { findOpenReview, REVIEW_CARD, type ReviewRow } from './review.ts';
import { insideFreeze } from './schedule-rule.ts';

const PUBLISH = 'content.draft.publish';
const iso = z.iso.datetime();
const body = z.strictObject({ publish_at: z.iso.datetime({ offset: true }) });
export const scheduleView = z.object({
  review_id: z.guid(),
  draft_id: z.guid(),
  status: z.enum(['approved', 'scheduled', 'in_approval']),
  publish_at: iso.nullable(),
  version: z.number().int(),
});

type Plan =
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'not_schedulable' }
  | { kind: 'move'; review: ReviewRow; outcome: string; taskKeys: string[] };

/** Which step the move completes: schedule an approved review, move (or re-approve) a scheduled one. */
async function plan(
  deps: ContentDeps,
  actor: Actor,
  input: { draftId: string; version: number; at: Date },
): Promise<Plan> {
  const draft = await findDraft(deps.pool, actor.access, {
    id: input.draftId,
    permission: PUBLISH,
  });
  if (!draft) return { kind: 'missing' };
  const review = await findOpenReview(deps.pool, draft.id);
  if (!review?.process_instance_id || !['approved', 'scheduled'].includes(review.status))
    return { kind: 'not_schedulable' };
  if (Number(review.version) !== input.version) return { kind: 'stale' };
  if (review.status === 'approved')
    return { kind: 'move', review, outcome: 'scheduled', taskKeys: ['schedule'] };
  const times = [review.publish_at, input.at];
  const frozen = await insideFreeze(deps.pool, actor.access.tenantId, times);
  const outcome = frozen ? 'reapproval' : 'rescheduled';
  return { kind: 'move', review, outcome, taskKeys: ['publish'] };
}

type Exchange = { request: FastifyRequest; reply: FastifyReply; audit: AuditStore };

function sendRefusal({ request, reply, audit }: Exchange, result: OutcomeMoveResult) {
  if (result.kind === 'not_found')
    return sendDenied(audit, request, reply, { status: 404, action: PUBLISH });
  if (result.kind === 'no_card')
    return sendProblem(request, reply, { status: 409, code: 'CARD_NOT_READY' });
  if (result.kind === 'no_column')
    return sendProblem(request, reply, { status: 409, code: 'NO_COLUMN_FOR_OUTCOME' });
  if (result.kind === 'precondition')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  if (result.kind === 'forbidden')
    return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
  if (result.kind === 'invalid_form')
    return sendProblem(request, reply, {
      status: 422,
      code: 'FORM_INVALID',
      errors: result.errors,
    });
  const detail = result.kind === 'rejected' ? result.reason : result.kind;
  return sendProblem(request, reply, { status: 409, code: 'TRANSITION_REJECTED', detail });
}

async function schedule(deps: ContentDeps & { engine: BpmEngine }, exchange: Exchange) {
  const request = exchange.request as FastifyRequest<{
    Params: { id: string };
    Body: z.infer<typeof body>;
  }>;
  const { reply } = exchange;
  const actor = assetActor(request);
  const at = new Date(request.body.publish_at);
  const version = Number(String(request.headers['if-match']).replace(/\D/g, ''));
  const planned = actor
    ? await plan(deps, actor, { draftId: request.params.id, version, at })
    : null;
  if (!actor || !planned || planned.kind === 'missing')
    return sendDenied(deps.audit, request, reply, { status: 404, action: PUBLISH });
  if (planned.kind === 'stale')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  if (planned.kind === 'not_schedulable')
    return sendProblem(request, reply, { status: 409, code: 'NOT_SCHEDULABLE' });
  const transition = { pool: deps.pool, engine: deps.engine, hooks: { [REVIEW_CARD]: reviewHook } };
  const result = await moveOpenCard(transition, actor, {
    processInstanceId: planned.review.process_instance_id ?? '',
    taskKeys: planned.taskKeys,
    outcome: planned.outcome,
    formData: { publish_at: at.toISOString() },
  });
  if (result.kind !== 'done') return sendRefusal(exchange, result);
  const moved = await findOpenReview(deps.pool, planned.review.draft_id);
  return reply.send(toScheduleView(moved ?? planned.review));
}

const toScheduleView = (row: ReviewRow) => ({
  review_id: row.id,
  draft_id: row.draft_id,
  status: row.status as z.infer<typeof scheduleView>['status'],
  publish_at: row.publish_at?.toISOString() ?? null,
  version: Number(row.version),
});

export function scheduleRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['content'],
      params: draftParams,
      headers: ifMatch,
      body,
      response: { 200: scheduleView },
    };
    app.post(
      '/drafts/:id/schedule',
      { config: { permission: PUBLISH }, schema },
      async (request, reply) => {
        const engine = deps.engine;
        if (!engine)
          return sendProblem(request, reply, { status: 503, code: 'WORKFLOW_UNAVAILABLE' });
        return schedule({ ...deps, engine }, { request, reply, audit: deps.audit });
      },
    );
  };
}
