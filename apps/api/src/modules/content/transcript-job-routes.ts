// Transcript media jobs (T-518, CNT-011, ADR-010 §2/§4; behind `feature.content.transcripts`,
// `content.asset.upload` in the asset's unit): `POST /assets/{id}/transcripts/generate` queues
// speech to text of the asset's current version (the media worker extracts 16 kHz mono audio, the
// worker sends it to the AI gateway's STT and stores the transcript); `POST /transcripts/{id}/burn-in`
// queues a WebM copy of the video with the transcript's current version drawn in — refused while
// that version is unreviewed AI output (409 TRANSCRIPT_NOT_REVIEWED). Both answer 202 with the job;
// media limits as for every media job (413/422).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, findAsset } from './assets.ts';
import { jobView, MEDIA_REFUSALS, toJobView } from './media-job-routes.ts';
import { createMediaJob } from './media-jobs.ts';
import { transcriptParams } from './transcript-schema.ts';
import { findTranscript, isReviewed, TRANSCRIPTS_FEATURE } from './transcripts.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['content'];
const write = { permission: ASSET_UPLOAD, feature: TRANSCRIPTS_FEATURE } as const;
const schema = { tags, params: transcriptParams, response: { 202: jobView } };
const REFUSALS = { ...MEDIA_REFUSALS, TRANSCRIPT_NOT_REVIEWED: 409 } as const;

function generateRoute(app: App, options: ContentDeps) {
  app.post(
    '/assets/:id/transcripts/generate',
    { config: write, schema },
    async (request, reply) => {
      const actor = assetActor(request);
      const outcome = await transaction(options.pool, async (tx) => {
        const lookup = { id: request.params.id, permission: ASSET_UPLOAD };
        const asset = actor && (await findAsset(tx, actor.access, lookup));
        return asset && actor
          ? createMediaJob(tx, actor, { asset, job: { kind: 'transcript' } })
          : null;
      });
      if (!outcome)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      if (typeof outcome === 'string')
        return sendProblem(request, reply, { status: REFUSALS[outcome], code: outcome });
      return reply.code(202).send(toJobView(outcome));
    },
  );
}

function burnInRoute(app: App, options: ContentDeps) {
  app.post('/transcripts/:id/burn-in', { config: write, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const outcome = await transaction(options.pool, async (tx) => {
      const lookup = { id: request.params.id, permission: ASSET_UPLOAD, lock: true };
      const found = actor && (await findTranscript(tx, actor.access, lookup));
      if (!found || !actor) return null;
      const { transcript, asset } = found;
      if (!isReviewed(transcript)) return 'TRANSCRIPT_NOT_REVIEWED' as const;
      if (asset.kind !== 'video') return 'MEDIA_NOT_VIDEO' as const;
      const job = {
        kind: 'burn_in' as const,
        transcript_id: transcript.id,
        transcript_version: transcript.current_version,
      };
      return createMediaJob(tx, actor, { asset, job });
    });
    if (!outcome)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (typeof outcome === 'string')
      return sendProblem(request, reply, { status: REFUSALS[outcome], code: outcome });
    return reply.code(202).send(toJobView(outcome));
  });
}

export function transcriptJobRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    generateRoute(app, options);
    burnInRoute(app, options);
  };
}
