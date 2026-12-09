// Publications over HTTP (T-324, PRD MKT-007/CNT-014). `POST /drafts/{id}/publications`
// (content.draft.publish on the draft) adds a target to the draft's open review: a Bale, Telegram
// or Rubika account of the tenant (tenant-wide or of the draft's unit) and the channel's chat id,
// optionally a finished image render of the reviewed version, optionally its own later time
// (publication-time.ts); the worker publishes it at the review's publication time or its own. `GET /drafts/{id}/publications` (content.draft.view) shows each
// target's state, receipt reference, export bundle, manual card and failure reason.
// `POST /publications/{id}/evidence` (content.draft.publish) ends a manual handoff, or settles a
// failed native post, with an https link and/or a file attached to the manual card; the card is
// closed and, when it was the last open publication, the review's publish step too (as the
// caller). 404 = draft not in scope (audited); 409 NO_OPEN_REVIEW, DUPLICATE_PUBLICATION,
// NOT_AWAITING_EVIDENCE; 422 UNKNOWN_ACCOUNT, UNKNOWN_RENDER, UNKNOWN_ATTACHMENT,
// PUBLISH_TIME_TOO_EARLY.
import type { FastifyBaseLogger } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import type { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { closeCard, isCardAttachment, type BpmEngine } from '../tasks/index.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { visibleDraft } from './draft-http.ts';
import { draftParams } from './draft-schema.ts';
import { DRAFT_VIEW, findDraft } from './drafts.ts';
import { closePublishStep } from './publication-close.ts';
import { timeProblem, timeRoute } from './publication-time.ts';
import {
  evidenceBody,
  publicationCreate,
  publicationList,
  publicationParams,
  publicationView,
  toPublicationView,
} from './publication-schema.ts';
import {
  changePublication,
  findPublication,
  insertPublication,
  listPublications,
  PUBLISH,
  recordPublication,
  type PublicationRow,
} from './publications.ts';
import { findRender } from './renders.ts';
import { lockOpenReview, type ReviewRow } from './review.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
type Create = z.infer<typeof publicationCreate>;
const IMAGE_KINDS = ['post', 'story', 'carousel'];

async function accountUsable(
  tx: ClientBase,
  input: { draft: { business_unit_id: string }; body: Create; tenantId: string },
) {
  const { rows } = await tx.query(
    `SELECT 1 FROM chnl.account WHERE id = $1 AND tenant_id = $2
        AND provider IN ('bale', 'telegram', 'rubika')
        AND (business_unit_id IS NULL OR business_unit_id = $3)`,
    [input.body.account_id, input.tenantId, input.draft.business_unit_id],
  );
  return rows.length === 1;
}

async function renderUsable(tx: ClientBase, renderId: string | undefined, review: ReviewRow) {
  if (!renderId) return true;
  const render = await findRender(tx, renderId);
  return (
    render?.draft_id === review.draft_id &&
    render.version_number === review.version_number &&
    render.status === 'done' &&
    IMAGE_KINDS.includes(render.kind)
  );
}

async function create(tx: ClientBase, actor: Actor, input: { draftId: string; body: Create }) {
  const { access } = actor;
  const draft = await findDraft(tx, access, { id: input.draftId, permission: PUBLISH });
  if (!draft) return 'missing';
  const review = await lockOpenReview(tx, draft.id);
  if (!review) return { status: 409, code: 'NO_OPEN_REVIEW' } as const;
  const { body } = input;
  if (!(await accountUsable(tx, { draft, body, tenantId: access.tenantId })))
    return { status: 422, code: 'UNKNOWN_ACCOUNT' } as const;
  if (!(await renderUsable(tx, body.render_id, review)))
    return { status: 422, code: 'UNKNOWN_RENDER' } as const;
  const publishAt = body.publish_at ? new Date(body.publish_at) : null;
  const problem = timeProblem(publishAt, review);
  if (problem) return problem;
  const target = {
    accountId: body.account_id,
    chatId: body.chat_id,
    renderId: body.render_id ?? null,
    publishAt,
  };
  const row = await insertPublication(tx, actor, {
    review,
    businessUnitId: draft.business_unit_id,
    target,
  });
  return row ?? ({ status: 409, code: 'DUPLICATE_PUBLICATION' } as const);
}

function createRoutes(app: App, deps: ContentDeps) {
  const schema = {
    tags: ['content'],
    params: draftParams,
    body: publicationCreate,
    response: { 201: publicationView },
  };
  app.post(
    '/drafts/:id/publications',
    { config: { permission: PUBLISH }, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const input = { draftId: request.params.id, body: request.body };
      const result = actor
        ? await transaction(deps.pool, (tx) => create(tx, actor, input))
        : 'missing';
      if (result === 'missing')
        return sendDenied(deps.audit, request, reply, { status: 404, action: PUBLISH });
      if ('code' in result) return sendProblem(request, reply, result);
      return reply.code(201).send(toPublicationView(result));
    },
  );
  const list = { tags: ['content'], params: draftParams, response: { 200: publicationList } };
  app.get(
    '/drafts/:id/publications',
    { config: { permission: DRAFT_VIEW }, schema: list },
    async (request, reply) => {
      const draft = await visibleDraft(deps.pool, request, request.params.id);
      if (!draft)
        return sendDenied(deps.audit, request, reply, { status: 404, action: DRAFT_VIEW });
      return { items: (await listPublications(deps.pool, draft.id)).map(toPublicationView) };
    },
  );
}

type Evidence = z.infer<typeof evidenceBody>;

async function attachmentProblem(tx: ClientBase, row: PublicationRow, body: Evidence) {
  if (!body.attachment_id) return null;
  const input = {
    tenantId: row.tenant_id,
    taskId: row.task_id ?? '',
    attachmentId: body.attachment_id,
  };
  if (row.task_id && (await isCardAttachment(tx, input))) return null;
  return { status: 422, code: 'UNKNOWN_ATTACHMENT' } as const;
}

async function recordEvidence(tx: ClientBase, actor: Actor, input: { id: string; body: Evidence }) {
  const publication = await findPublication(tx, input.id, true);
  const lookup = { id: publication?.draft_id ?? '', permission: PUBLISH };
  if (!publication || !(await findDraft(tx, actor.access, lookup))) return 'missing';
  if (!['awaiting_manual', 'failed'].includes(publication.status))
    return { status: 409, code: 'NOT_AWAITING_EVIDENCE' } as const;
  const problem = await attachmentProblem(tx, publication, input.body);
  if (problem) return problem;
  const row = await changePublication(tx, publication, {
    status: 'published',
    method: 'manual',
    evidence_url: input.body.url ?? null,
    evidence_attachment_id: input.body.attachment_id ?? null,
    evidence_by: actor.actorId,
    evidence_at: new Date(),
  });
  await recordPublication(tx, row, { action: PUBLISH, actor });
  return row;
}

/** The manual card and, when nothing else is open, the review's publish step; a failure leaves the
 * manual card for people (the evidence is already stored) and the publish step to the worker's
 * retry (publication-close.ts). */
async function closeAfterEvidence(
  deps: { pool: ContentDeps['pool']; engine: BpmEngine; log: FastifyBaseLogger },
  actor: Actor,
  row: PublicationRow,
) {
  const transition = { pool: deps.pool, engine: deps.engine };
  try {
    if (row.task_id) await closeCard(transition, actor, row.task_id);
    await closePublishStep(transition, actor, row.review_id);
  } catch (error) {
    deps.log.warn({ err: error, publication: row.id }, 'publication cards not closed');
  }
}

function evidenceRoute(app: App, deps: ContentDeps) {
  const schema = {
    tags: ['content'],
    params: publicationParams,
    body: evidenceBody,
    response: { 200: publicationView },
  };
  app.post(
    '/publications/:id/evidence',
    { config: { permission: PUBLISH }, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const input = { id: request.params.id, body: request.body };
      const result = actor
        ? await transaction(deps.pool, (tx) => recordEvidence(tx, actor, input))
        : 'missing';
      if (result === 'missing' || !actor)
        return sendDenied(deps.audit, request, reply, { status: 404, action: PUBLISH });
      if ('code' in result) return sendProblem(request, reply, result);
      if (deps.engine)
        await closeAfterEvidence({ ...deps, engine: deps.engine, log: request.log }, actor, result);
      return reply.send(toPublicationView((await findPublication(deps.pool, result.id)) ?? result));
    },
  );
}

export function publicationRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    createRoutes(app, deps);
    evidenceRoute(app, deps);
    timeRoute(app, deps);
  };
}
