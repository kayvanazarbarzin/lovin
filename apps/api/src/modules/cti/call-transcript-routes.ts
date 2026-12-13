// Call transcript review (T-522, CTI-008, ADR-010 §5): the review queue, one transcript (every read
// is audited) and a person's correction (If-Match, audited, redacted like the speech-to-text text).
// The guard answers 403 without cti.recording.view; a transcript outside the caller's scope, or
// gone with its recording, is the same audited 404. People only: services never read them here.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import {
  addCallVersion,
  callSegmentsInput,
  findCallTranscript,
  listCallTranscripts,
  RECORDING_VIEW,
  TRANSCRIPTION_FEATURE,
  type CallSegment,
  type CallTranscriptDetail,
  type CallTranscriptRow,
} from './call-transcripts.ts';
import { decodeCursor } from '../../time-cursor.ts';
import { actorOf } from './connection-http.ts';

interface Deps {
  pool: Pool;
  audit: AuditStore;
}
type App = Parameters<FastifyPluginAsyncZod>[0];

const config = { permission: RECORDING_VIEW, feature: TRANSCRIPTION_FEATURE } as const;
const params = z.object({ id: z.guid() });
const STATUSES = ['queued', 'running', 'review', 'reviewed', 'failed'] as const;
const summary = z.object({
  id: z.guid(),
  recording_id: z.guid(),
  call_id: z.guid(),
  status: z.enum(STATUSES),
  error: z.string().nullable(),
  current_version: z.int(),
  version: z.int(),
  model_version: z.string().nullable(),
  reviewed_by: z.guid().nullable(),
  reviewed_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  call: z.object({
    started_at: z.string(),
    direction: z.string(),
    queue: z.string().nullable(),
    agent_user_id: z.guid().nullable(),
  }),
});
const segment = z.object({
  start: z.number(),
  end: z.number(),
  text: z.string(),
  confidence: z.number().optional(),
});
const detail = summary.extend({
  segments: z.array(segment),
  origin: z.enum(['stt', 'person']).nullable(),
  redactions: z.int(),
});

const toSummary = (row: CallTranscriptRow) => ({
  id: row.id,
  recording_id: row.recording_id,
  call_id: row.call_id,
  status: row.status,
  error: row.error,
  current_version: row.current_version,
  version: row.version,
  model_version: typeof row.ai?.['model_version'] === 'string' ? row.ai['model_version'] : null,
  reviewed_by: row.reviewed_by,
  reviewed_at: row.reviewed_at?.toISOString() ?? null,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
  call: {
    started_at: row.started_at.toISOString(),
    direction: row.direction,
    queue: row.queue,
    agent_user_id: row.agent_user_id,
  },
});
const toDetail = (row: CallTranscriptDetail) => ({
  ...toSummary(row),
  segments: row.segments,
  origin: row.origin,
  redactions: row.redactions,
});

function listRoute(app: App, deps: Deps) {
  const query = z.object({
    status: z.enum(STATUSES).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  });
  const schema = {
    tags: ['cti'],
    querystring: query,
    response: { 200: z.object({ items: z.array(summary), next_cursor: z.string().nullable() }) },
  };
  app.get('/cti/transcripts', { config, schema }, async (request, reply) => {
    if (!request.access) throw new Error('permission guard did not run');
    const { status, limit } = request.query;
    const cursor = decodeCursor(request.query.cursor);
    if (request.query.cursor && !cursor)
      return sendProblem(request, reply, { status: 400, code: 'VALIDATION_FAILED' });
    const page = await listCallTranscripts(deps.pool, request.access, { status, cursor, limit });
    return { items: page.rows.map(toSummary), next_cursor: page.next };
  });
}

function readRoute(app: App, deps: Deps) {
  const schema = { tags: ['cti'], params, response: { 200: detail } };
  app.get('/cti/transcripts/:id', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
    const found = await findCallTranscript(deps.pool, actor.access, { id: request.params.id });
    if (!found)
      return sendDenied(deps.audit, request, reply, { status: 404, action: RECORDING_VIEW });
    await writeAudit(deps.pool, {
      tenant_id: found.tenant_id,
      actor_type: 'user',
      actor_id: actor.actorId,
      action: 'cti.transcript.read',
      entity_type: 'cti.transcript',
      entity_id: found.id,
      changes: { version: found.current_version },
      outcome: 'success',
      correlation_id: actor.correlationId,
    });
    reply.header('etag', `"${found.version}"`).header('cache-control', 'no-store');
    return toDetail(found);
  });
}

type Saved = CallTranscriptDetail | 'missing' | 'not_ready' | 'conflict';
type Actor = NonNullable<ReturnType<typeof actorOf>>;

/** A person's corrected segments as the next (redacted) version; the transcript is reviewed. */
async function storeReview(
  tx: PoolClient,
  actor: Actor,
  input: { id: string; expected: number; segments: CallSegment[] },
): Promise<Saved> {
  const found = await findCallTranscript(tx, actor.access, { id: input.id, lock: true });
  if (!found) return 'missing';
  if (found.status !== 'review' && found.status !== 'reviewed') return 'not_ready';
  if (found.version !== input.expected) return 'conflict';
  const added = await addCallVersion(tx, found, {
    segments: input.segments,
    origin: 'person',
    userId: actor.actorId,
  });
  await tx.query(
    `UPDATE call.transcript SET status = 'reviewed', current_version = $2, version = version + 1,
       reviewed_by = $3, reviewed_at = now(), updated_at = now() WHERE id = $1`,
    [found.id, added.number, actor.actorId],
  );
  await writeAudit(tx, {
    tenant_id: found.tenant_id,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'cti.transcript.review',
    entity_type: 'cti.transcript',
    entity_id: found.id,
    changes: { version: added.number, redactions: added.redactions },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  return (await findCallTranscript(tx, actor.access, { id: found.id })) ?? 'missing';
}

function saveRoute(app: App, deps: Deps) {
  const schema = {
    tags: ['cti'],
    params,
    headers: z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) }),
    body: z.strictObject({ segments: callSegmentsInput }),
    response: { 201: detail },
  };
  app.post('/cti/transcripts/:id/versions', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
    const input = {
      id: request.params.id,
      expected: Number(request.headers['if-match'].replace(/\D/gu, '')),
      segments: request.body.segments,
    };
    const saved = await transaction(deps.pool, (tx) => storeReview(tx, actor, input));
    if (saved === 'missing')
      return sendDenied(deps.audit, request, reply, { status: 404, action: RECORDING_VIEW });
    if (saved === 'not_ready')
      return sendProblem(request, reply, { status: 409, code: 'TRANSCRIPT_NOT_READY' });
    if (saved === 'conflict')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    reply.header('etag', `"${saved.version}"`).header('cache-control', 'no-store');
    return reply.status(201).send(toDetail(saved));
  });
}

export function callTranscriptRoutes(deps: Deps): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, deps);
    readRoute(app, deps);
    saveRoute(app, deps);
  };
}
