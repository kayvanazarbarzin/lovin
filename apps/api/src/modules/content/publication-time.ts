// A publication's own time (T-324c): one approved review can go out on each channel at its own
// time (Bale at nine, Rubika at six). `publish_at` on create, or `PATCH /publications/{id}`
// (content.draft.publish on the draft, If-Match = the publication's version) sets or clears it
// while the publication is `scheduled` (409 NOT_RESCHEDULABLE once it started or ended, and for a
// campaign touchpoint's, whose time is the touchpoint's); 422 PUBLISH_TIME_TOO_EARLY for a time
// not in the future or before the review's time; 412 stale; 404 draft not in scope (audited). The
// publish job waits for the later of both, so nothing goes out before the approved time and moving
// the review later also delays the targets that were due before it.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { ifMatch } from './draft-schema.ts';
import { findDraft } from './drafts.ts';
import {
  publicationParams,
  publicationView,
  publishAtInput,
  toPublicationView,
} from './publication-schema.ts';
import { changePublication, findPublication, PUBLISH, recordPublication } from './publications.ts';
import { findOpenReview } from './review.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const body = z.strictObject({ publish_at: publishAtInput.nullable() });

/** A target's own time must be in the future and not before the review's time. */
export function timeProblem(at: Date | null, review: { publish_at: Date | null }) {
  if (!at) return null;
  if (at.getTime() > Date.now() && (!review.publish_at || at >= review.publish_at)) return null;
  return { status: 422, code: 'PUBLISH_TIME_TOO_EARLY' } as const;
}

async function retime(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; at: Date | null },
) {
  const publication = await findPublication(tx, input.id, true);
  const lookup = { id: publication?.draft_id ?? '', permission: PUBLISH };
  if (!publication || !(await findDraft(tx, actor.access, lookup))) return 'missing';
  if (publication.status !== 'scheduled' || publication.touchpoint_id)
    return { status: 409, code: 'NOT_RESCHEDULABLE' } as const;
  if (Number(publication.version) !== input.version)
    return { status: 412, code: 'VERSION_CONFLICT' } as const;
  const review = await findOpenReview(tx, publication.draft_id);
  const problem = timeProblem(input.at, review ?? { publish_at: null });
  if (problem) return problem;
  const row = await changePublication(tx, publication, { publish_at: input.at });
  await recordPublication(tx, row, { action: PUBLISH, actor });
  return row;
}

export function timeRoute(app: App, deps: ContentDeps) {
  const schema = {
    tags: ['content'],
    params: publicationParams,
    headers: ifMatch,
    body,
    response: { 200: publicationView },
  };
  app.patch(
    '/publications/:id',
    { config: { permission: PUBLISH }, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const version = Number(String(request.headers['if-match']).replace(/\D/g, ''));
      const at = request.body.publish_at ? new Date(request.body.publish_at) : null;
      const input = { id: request.params.id, version, at };
      const result = actor
        ? await transaction(deps.pool, (tx) => retime(tx, actor, input))
        : 'missing';
      if (result === 'missing')
        return sendDenied(deps.audit, request, reply, { status: 404, action: PUBLISH });
      if ('code' in result) return sendProblem(request, reply, result);
      return reply.send(toPublicationView(result));
    },
  );
}
