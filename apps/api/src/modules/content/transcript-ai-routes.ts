// Translation and rewrite of a transcript through the AI gateway (T-518, CNT-011; behind
// `feature.content.transcripts`, `content.asset.upload` in the asset's unit): `POST
// /transcripts/{id}/translate {language}` makes a new transcript in that language whose segments
// keep the source's times; `POST /transcripts/{id}/rewrite` (`If-Match`) adds a rewritten version of
// a Persian transcript. Both are AI output with provenance (prompt key, model version, traces, the
// source and its version) and stay unreviewed — not exported or burned in — until a person saves
// a version. Only reviewed text is sent (409 TRANSCRIPT_NOT_REVIEWED); no gateway = 503
// AI_NOT_CONFIGURED; more than 400 segments = 413 TRANSCRIPT_TOO_LONG; gateway refusals pass through.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { GatewayError, rewriteLines, type AiGateway, type LinesRequest } from '../ai/index.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, type Actor } from './assets.ts';
import { ifMatch } from './draft-schema.ts';
import { sendTranscript, transcriptDetail, transcriptParams } from './transcript-schema.ts';
import {
  addVersion,
  auditTranscript,
  findTranscript,
  insertTranscript,
  isReviewed,
  LANGUAGES,
  readTranscript,
  TRANSCRIPTS_FEATURE,
  type TranscriptRow,
} from './transcripts.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['content'];
const params = transcriptParams;
const write = { permission: ASSET_UPLOAD, feature: TRANSCRIPTS_FEATURE } as const;
const MAX_AI_SEGMENTS = 400;

function refusalOf(options: ContentDeps, transcript: TranscriptRow) {
  if (!options.gateway) return { status: 503, code: 'AI_NOT_CONFIGURED' };
  if (!isReviewed(transcript)) return { status: 409, code: 'TRANSCRIPT_NOT_REVIEWED' };
  if (transcript.segments.length > MAX_AI_SEGMENTS)
    return { status: 413, code: 'TRANSCRIPT_TOO_LONG' };
  return null;
}

/** The model's lines in the source's segments, with their provenance; null after a refusal. */
async function generate(
  context: { request: FastifyRequest; reply: FastifyReply; gateway: AiGateway },
  input: { actor: Actor; transcript: TranscriptRow; ask: Pick<LinesRequest, 'mode' | 'language'> },
) {
  const { transcript, actor } = input;
  try {
    const answer = await rewriteLines(context.gateway, {
      ...input.ask,
      lines: transcript.segments.map((segment) => segment.text),
      correlationId: actor.correlationId,
    });
    const segments = transcript.segments.map((segment, index) => ({
      start: segment.start,
      end: segment.end,
      text: answer.lines[index] ?? '',
    }));
    const ai = {
      mode: input.ask.mode,
      prompt_key: answer.promptKey,
      model_version: answer.modelVersion,
      trace_ids: answer.traceIds,
      source_id: transcript.id,
      source_version: transcript.current_version,
    };
    return { segments, ai, origin: 'ai' as const, createdBy: actor.actorId };
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    await sendProblem(context.request, context.reply, { status: error.status, code: error.code });
    return null;
  }
}

function translateRoute(app: App, options: ContentDeps) {
  const body = z.strictObject({ language: z.enum(LANGUAGES) });
  const schema = { tags, params, body, response: { 201: transcriptDetail } };
  app.post('/transcripts/:id/translate', { config: write, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const lookup = { id: request.params.id, permission: ASSET_UPLOAD };
    const found = actor && (await findTranscript(options.pool, actor.access, lookup));
    if (!found || !actor)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    const { language } = request.body;
    const refusal =
      refusalOf(options, found.transcript) ??
      (found.transcript.language === language ? { status: 422, code: 'SAME_LANGUAGE' } : null);
    if (refusal || !options.gateway)
      return sendProblem(request, reply, refusal ?? { status: 503, code: 'AI_NOT_CONFIGURED' });
    const context = { request, reply, gateway: options.gateway };
    const ask = { mode: 'translate' as const, language };
    const first = await generate(context, { actor, transcript: found.transcript, ask });
    if (!first) return reply;
    const created = await transaction(options.pool, async (tx) => {
      const again = await findTranscript(tx, actor.access, lookup);
      if (!again) return null;
      const asset = { ...again.asset, tenant_id: actor.access.tenantId };
      const sourceId = again.transcript.id;
      const id = await insertTranscript(tx, { asset, language, sourceId, first });
      const changes = { source_id: sourceId, language, trace_ids: first.ai.trace_ids };
      await auditTranscript(tx, actor, { id, action: 'content.transcript.translate', changes });
      return readTranscript(tx, id);
    });
    if (!created)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    return sendTranscript(reply, created, 201);
  });
}

type Generated = NonNullable<Awaited<ReturnType<typeof generate>>>;

/** The rewrite as the next version, unless the transcript changed meanwhile ('stale'). */
async function storeRewrite(
  tx: ClientBase,
  input: { actor: Actor; id: string; expected: number; version: Generated },
) {
  const { actor, id, version } = input;
  const lookup = { id, permission: ASSET_UPLOAD, lock: true };
  const again = await findTranscript(tx, actor.access, lookup);
  if (!again) return null;
  if (again.transcript.version !== input.expected) return 'stale' as const;
  await addVersion(tx, again.transcript, version);
  const changes = {
    version: again.transcript.current_version + 1,
    trace_ids: version.ai.trace_ids,
  };
  await auditTranscript(tx, actor, { id, action: 'content.transcript.rewrite', changes });
  return readTranscript(tx, id);
}

function rewriteRoute(app: App, options: ContentDeps) {
  const schema = { tags, params, headers: ifMatch, response: { 201: transcriptDetail } };
  app.post('/transcripts/:id/rewrite', { config: write, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const expected = Number(request.headers['if-match'].replace(/\D/g, ''));
    const lookup = { id: request.params.id, permission: ASSET_UPLOAD };
    const found = actor && (await findTranscript(options.pool, actor.access, lookup));
    if (!found || !actor)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    const { transcript } = found;
    const refusal =
      refusalOf(options, transcript) ??
      (transcript.version === expected ? null : { status: 412, code: 'VERSION_CONFLICT' }) ??
      (transcript.language === 'fa' ? null : { status: 422, code: 'LANGUAGE_NOT_SUPPORTED' });
    if (refusal || !options.gateway)
      return sendProblem(request, reply, refusal ?? { status: 503, code: 'AI_NOT_CONFIGURED' });
    const context = { request, reply, gateway: options.gateway };
    const ask = { mode: 'rewrite' as const, language: 'fa' as const };
    const version = await generate(context, { actor, transcript, ask });
    if (!version) return reply;
    const saved = await transaction(options.pool, (tx) =>
      storeRewrite(tx, { actor, id: transcript.id, expected, version }),
    );
    if (!saved)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (saved === 'stale')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    return sendTranscript(reply, saved, 201);
  });
}

export function transcriptAiRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    translateRoute(app, options);
    rewriteRoute(app, options);
  };
}
