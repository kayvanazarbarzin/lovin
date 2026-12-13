// Meeting recordings API (T-543, E17 P1): the list in the caller's meeting.recording.view scope
// and one recording's MP4, decrypted while it streams to the caller (the web relays it). Reading
// a file is audited; an id outside the scope, removed or past retention is the same audited 404.
// Behind feature.meetings.recording (404 while off). People only: services never read them here.
import type { Access } from '@lavin/authz';
import { openStream, type ObjectStore } from '@lavin/files';
import type { Kek } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { decodeCursor } from '../../time-cursor.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import { RECORDING_FEATURE, RECORDING_VIEW } from './meetings.ts';
import { findRecording, listRecordings, type RecordingRow } from './recordings.ts';

export interface MeetingRecordingDeps {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  /** Null without object storage: the list still answers, a file is 503. */
  store: ObjectStore | null;
}
type App = Parameters<FastifyPluginAsyncZod>[0];

const config = { permission: RECORDING_VIEW, feature: RECORDING_FEATURE } as const;
const recording = z.object({
  id: z.guid(),
  meeting_id: z.guid(),
  meeting_title: z.string(),
  recorded_at: z.string(),
  retain_until: z.string(),
  size_bytes: z.int(),
});

const toItem = (row: RecordingRow) => ({
  id: row.id,
  meeting_id: row.meeting_id,
  meeting_title: row.meeting_title,
  recorded_at: row.recorded_at.toISOString(),
  retain_until: row.retain_until.toISOString(),
  size_bytes: Number(row.size_bytes),
});

function listRoute(app: App, deps: MeetingRecordingDeps) {
  const query = z.object({
    meeting_id: z.guid().optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  });
  const schema = {
    tags: ['meetings'],
    querystring: query,
    response: { 200: z.object({ items: z.array(recording), next_cursor: z.string().nullable() }) },
  };
  app.get('/meetings/recordings', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    const cursor = decodeCursor(request.query.cursor);
    if (request.query.cursor && !cursor)
      return sendProblem(request, reply, { status: 400, code: 'VALIDATION_FAILED' });
    const input = { meetingId: request.query.meeting_id, cursor, limit: request.query.limit };
    const page = await listRecordings(deps.pool, access, input);
    reply.header('cache-control', 'no-store');
    return { items: page.rows.map(toItem), next_cursor: page.next };
  });
}

/** The decrypted video; the object store's response ends with it, or at once if opening fails. */
async function openVideo(store: ObjectStore, kek: Kek, found: RecordingRow) {
  const stored = await store.getStream(found.locator);
  try {
    const sealed = { body: stored.body, wrappedKey: found.wrapped_dek, kekId: found.kek_id };
    const video = openStream(kek, sealed, found.locator);
    video.once('close', () => stored.body.destroy());
    return video;
  } catch (error) {
    stored.body.destroy();
    throw error;
  }
}

function fileRoute(app: App, deps: MeetingRecordingDeps) {
  const schema = { tags: ['meetings'], params: z.object({ id: z.guid() }) };
  app.get('/meetings/recordings/:id/file', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    const found = access.userId ? await findRecording(deps.pool, access, request.params.id) : null;
    if (!found || !access.userId)
      return sendDenied(deps.audit, request, reply, { status: 404, action: RECORDING_VIEW });
    if (!deps.store)
      return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
    // Audited before anything is opened, so no stream or key is left behind if the audit fails.
    await writeAudit(deps.pool, {
      tenant_id: found.tenant_id,
      actor_type: 'user',
      actor_id: access.userId,
      action: 'meeting.recording.read',
      entity_type: 'meeting.recording',
      entity_id: found.id,
      changes: { meeting_id: found.meeting_id },
      outcome: 'success',
      correlation_id: request.id,
    });
    const video = await openVideo(deps.store, deps.kek, found);
    return reply
      .header('cache-control', 'no-store')
      .header('content-length', found.size_bytes)
      .header('content-disposition', `attachment; filename="meeting-recording-${found.id}.mp4"`)
      .type('video/mp4')
      .send(video);
  });
}

export function meetingRecordingRoutes(deps: MeetingRecordingDeps): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, deps);
    fileRoute(app, deps);
  };
}
