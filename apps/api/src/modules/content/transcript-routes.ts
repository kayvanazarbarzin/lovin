// Transcript routes (T-518, CNT-011; behind `feature.content.transcripts`; the asset's
// `content.asset.view` to read and `content.asset.upload` to write, in its unit): list and add a
// person's transcript of a video or audio asset, read one, save a version (`If-Match`, stale =
// 412), and export it as SRT or WebVTT — refused with 409 TRANSCRIPT_NOT_REVIEWED while the current
// version is AI output no person has saved. Hidden assets and transcripts = 404 + audit.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, ASSET_VIEW, findAsset } from './assets.ts';
import { ifMatch } from './draft-schema.ts';
import { toSrt, toVtt } from './subtitles.ts';
import {
  sendTranscript,
  toSummary,
  transcriptCreate,
  transcriptDetail,
  transcriptParams,
  transcriptSave,
  transcriptSummary,
} from './transcript-schema.ts';
import {
  addVersion,
  auditTranscript,
  findTranscript,
  insertTranscript,
  isReviewed,
  listTranscripts,
  readTranscript,
  TRANSCRIPTS_FEATURE,
} from './transcripts.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['content'];
const params = transcriptParams;
const read = { permission: ASSET_VIEW, feature: TRANSCRIPTS_FEATURE } as const;
const write = { permission: ASSET_UPLOAD, feature: TRANSCRIPTS_FEATURE } as const;

function listRoute(app: App, options: ContentDeps) {
  const items = z.object({ items: z.array(transcriptSummary) });
  const schema = { tags, params, response: { 200: items } };
  app.get('/assets/:id/transcripts', { config: read, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const asset =
      actor &&
      (await findAsset(options.pool, actor.access, {
        id: request.params.id,
        permission: ASSET_VIEW,
      }));
    if (!asset)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
    return { items: (await listTranscripts(options.pool, asset.id)).map(toSummary) };
  });
}

function createRoute(app: App, options: ContentDeps) {
  const schema = { tags, params, body: transcriptCreate, response: { 201: transcriptDetail } };
  app.post('/assets/:id/transcripts', { config: write, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const { language, segments } = request.body;
    const created = await transaction(options.pool, async (tx) => {
      const lookup = { id: request.params.id, permission: ASSET_UPLOAD };
      const asset = actor && (await findAsset(tx, actor.access, lookup));
      if (!asset || !actor) return null;
      if (asset.kind !== 'video' && asset.kind !== 'audio') return 'MEDIA_NOT_VIDEO' as const;
      const id = await insertTranscript(tx, {
        asset: { ...asset, tenant_id: actor.access.tenantId },
        language,
        first: { segments, origin: 'person', ai: null, createdBy: actor.actorId },
      });
      const changes = { asset_id: asset.id, language, segments: segments.length };
      await auditTranscript(tx, actor, { id, action: 'content.transcript.create', changes });
      return readTranscript(tx, id);
    });
    if (!created)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (typeof created === 'string')
      return sendProblem(request, reply, { status: 422, code: created });
    return sendTranscript(reply, created, 201);
  });
}

function readRoute(app: App, options: ContentDeps) {
  const schema = { tags, params, response: { 200: transcriptDetail } };
  app.get('/transcripts/:id', { config: read, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const lookup = { id: request.params.id, permission: ASSET_VIEW };
    const found = actor && (await findTranscript(options.pool, actor.access, lookup));
    if (!found)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
    return sendTranscript(reply, found.transcript);
  });
}

function saveRoute(app: App, options: ContentDeps) {
  const body = transcriptSave;
  const schema = { tags, params, headers: ifMatch, body, response: { 201: transcriptDetail } };
  app.post('/transcripts/:id/versions', { config: write, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const expected = Number(request.headers['if-match'].replace(/\D/g, ''));
    const saved = await transaction(options.pool, async (tx) => {
      const lookup = { id: request.params.id, permission: ASSET_UPLOAD, lock: true };
      const found = actor && (await findTranscript(tx, actor.access, lookup));
      if (!found || !actor) return null;
      const { transcript } = found;
      if (transcript.version !== expected) return 'stale' as const;
      const { segments } = request.body;
      await addVersion(tx, transcript, {
        segments,
        origin: 'person',
        ai: null,
        createdBy: actor.actorId,
      });
      const changes = {
        version: transcript.current_version + 1,
        reviewed_ai: !isReviewed(transcript),
      };
      await auditTranscript(tx, actor, {
        id: transcript.id,
        action: 'content.transcript.save',
        changes,
      });
      return readTranscript(tx, transcript.id);
    });
    if (!saved)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (saved === 'stale')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    return sendTranscript(reply, saved, 201);
  });
}

function subtitlesRoute(app: App, options: ContentDeps) {
  const querystring = z.object({ format: z.enum(['srt', 'vtt']).default('vtt') });
  const schema = { tags, params, querystring };
  app.get('/transcripts/:id/subtitles', { config: read, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const lookup = { id: request.params.id, permission: ASSET_VIEW };
    const found = actor && (await findTranscript(options.pool, actor.access, lookup));
    if (!found)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
    if (!isReviewed(found.transcript))
      return sendProblem(request, reply, { status: 409, code: 'TRANSCRIPT_NOT_REVIEWED' });
    const { format } = request.query;
    const { segments, id, language } = found.transcript;
    return reply
      .type(format === 'vtt' ? 'text/vtt; charset=utf-8' : 'application/x-subrip; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="transcript-${id}.${language}.${format}"`,
      )
      .send(format === 'vtt' ? toVtt(segments, language) : toSrt(segments, language));
  });
}

export function transcriptRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, options);
    createRoute(app, options);
    readRoute(app, options);
    saveRoute(app, options);
    subtitlesRoute(app, options);
  };
}
