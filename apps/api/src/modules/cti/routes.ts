// GET /cti/calls/{id}: call data (ADR-005 §CTI 5). Scope: cti.call.view on the call's agent
// (own/assigned) or the whole tenant; the contact is returned as a CRM id + confidence only, and a
// voice bot's hand-off (T-559) as its reason and masked turn texts.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import { botToolRoutes } from './bot-tool-routes.ts';
import { callAnalysisRoutes } from './call-analysis-routes.ts';
import { callTranscriptRoutes } from './call-transcript-routes.ts';
import { connectionRoutes } from './connection-routes.ts';
import { dialRoutes } from './dial.ts';
import { extensionRoutes } from './extensions.ts';
import { callHandoff, HANDOFF_REASONS } from './handoff.ts';
import { handoffRoutes, handoffTurn } from './handoff-routes.ts';
import { monitorRoutes } from './monitor-routes.ts';
import { queueRoutes } from './queue-routes.ts';
import { recordingRoutes, type RecordingDeps } from './recordings.ts';
import { scheduledCallRoutes } from './scheduled-calls.ts';
import { streamScreenPops } from './stream.ts';

const call = z.object({
  id: z.guid(),
  connection_id: z.guid(),
  direction: z.enum(['inbound', 'outbound', 'internal']),
  caller_number: z.string().nullable(),
  disposition: z.string().nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  match: z.object({ contact_id: z.string(), confidence: z.number() }).optional(),
  has_recording: z.boolean(),
  bot: z
    .object({ reason: z.enum(HANDOFF_REASONS), status: z.string(), turns: handoffTurn.array() })
    .optional(),
});

interface CallRow {
  id: string;
  connection_id: string;
  direction: 'inbound' | 'outbound' | 'internal';
  caller_number: string | null;
  disposition: string | null;
  started_at: Date;
  ended_at: Date | null;
  contact_id: string | null;
  confidence: string | null;
  has_recording: boolean;
}

async function findCall(pool: Pool, access: Access, id: string) {
  const scope = scopeFilter(access, 'cti.call.view', {
    columns: { tenant: 'c.tenant_id', assignee: 'c.agent_user_id', owner: 'c.agent_user_id' },
    firstParameter: 2,
  });
  const { rows } = await pool.query<CallRow>(
    `SELECT c.id, c.connection_id, c.direction, c.caller_number, c.disposition, c.started_at, c.ended_at,
            i.crm_contact_id AS contact_id, i.confidence::text,
            EXISTS (SELECT 1 FROM call.recording r WHERE r.call_id = c.id) AS has_recording
       FROM call.call c
       LEFT JOIN LATERAL (SELECT crm_contact_id, confidence FROM cust.identity
                           WHERE tenant_id = c.tenant_id AND identity_type = 'phone'
                             AND identity_value = c.caller_number AND unlinked_at IS NULL
                           ORDER BY confidence DESC LIMIT 1) i ON true
      WHERE c.id = $1 AND ${scope.text}`,
    [id, ...scope.values],
  );
  const row = rows[0];
  if (!row) return null;
  const { contact_id, confidence, ...rest } = row;
  const bot = await callHandoff(pool, id);
  return {
    ...rest,
    ...(bot ? { bot } : {}),
    started_at: row.started_at.toISOString(),
    ended_at: row.ended_at?.toISOString() ?? null,
    ...(contact_id ? { match: { contact_id, confidence: Number(confidence) } } : {}),
  };
}

export interface CtiOptions {
  pool: Pool;
  audit: AuditStore;
  /** PBX connection admin (T-219): needs the KEK to seal AMI accounts; off without it. */
  connections?: {
    kek: Kek;
    testTimeoutMs?: number;
    /** Plugin drivers' adapter address (T-551); tests pass a stub. */
    pluginAdapterUrl?: (pluginId: string) => string;
  };
  /** Recording links (T-218): need the KEK; without an object store they answer 503. */
  recordings?: Pick<RecordingDeps, 'kek' | 'store'>;
}

export function ctiRoutes(options: CtiOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = {
      tags: ['cti'],
      params: z.object({ id: z.guid() }),
      response: { 200: call },
    };
    const config = { permission: 'cti.call.view' as const };
    app.get('/cti/calls/:id', { config, schema: routeSchema }, async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const found = await findCall(options.pool, request.access, request.params.id);
      return (
        found ?? sendDenied(options.audit, request, reply, { status: 404, action: 'cti.call.view' })
      );
    });
    app.get('/cti/stream', { config, schema: { tags: ['cti'] } }, async (request, reply) => {
      await streamScreenPops(options.pool, { request, reply }, request.access as Access);
    });
    await app.register(extensionRoutes(options));
    await app.register(dialRoutes(options));
    await app.register(scheduledCallRoutes(options));
    await app.register(queueRoutes(options));
    await app.register(monitorRoutes(options));
    await app.register(handoffRoutes(options));
    await app.register(botToolRoutes(options));
    await app.register(callTranscriptRoutes(options));
    await app.register(callAnalysisRoutes(options));
    if (options.connections)
      await app.register(connectionRoutes({ ...options, ...options.connections }));
    if (options.recordings)
      await app.register(recordingRoutes({ ...options, ...options.recordings }));
  };
}
