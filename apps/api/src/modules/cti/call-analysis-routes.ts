// Call analysis (T-523, PRD CTI-008 / AI-009; behind `feature.cti.call_analysis`): the analyses of a
// call or of a case's calls (each one returned is audited: the summary is read from the call), and a
// person's decision on a complaint suggestion (If-Match). The guard answers 403 without
// cti.recording.view; opening a case also needs support.case.create (audited 403). An analysis
// outside the caller's scope, or gone with its recording, is the same audited 404.
import { hasPermission } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import {
  decideCallAnalysis,
  listCallAnalyses,
  type CallAnalysisRow,
  type Decided,
} from './call-analyses.ts';
import { ANALYSIS_FEATURE } from './call-analysis.ts';
import { RECORDING_VIEW } from './call-transcripts.ts';
import { actorOf } from './connection-http.ts';

interface Deps {
  pool: Pool;
  audit: AuditStore;
}
type App = Parameters<FastifyPluginAsyncZod>[0];

const config = { permission: RECORDING_VIEW, feature: ANALYSIS_FEATURE } as const;
const CASE_CREATE = 'support.case.create';
const view = z.object({
  id: z.guid(),
  call_id: z.guid(),
  transcript_id: z.guid(),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  error: z.string().nullable(),
  transcript_version: z.int(),
  summary: z.string().nullable(),
  sentiment: z.enum(['positive', 'neutral', 'negative']).nullable(),
  complaint: z.boolean().nullable(),
  model_version: z.string().nullable(),
  prompt_version: z.int().nullable(),
  decision: z.enum(['case_opened', 'dismissed']).nullable(),
  case_id: z.guid().nullable(),
  decided_by: z.guid().nullable(),
  decided_at: z.string().nullable(),
  version: z.int(),
  updated_at: z.string(),
});

const aiField = (row: CallAnalysisRow, key: string) => row.ai?.[key] ?? null;
const toView = (row: CallAnalysisRow): z.output<typeof view> => ({
  id: row.id,
  call_id: row.call_id,
  transcript_id: row.transcript_id,
  status: row.status,
  error: row.error,
  transcript_version: row.transcript_version,
  summary: row.summary,
  sentiment: row.sentiment,
  complaint: row.complaint,
  model_version: aiField(row, 'model_version') as string | null,
  prompt_version: aiField(row, 'prompt_version') as number | null,
  decision: row.decision,
  case_id: row.case_id,
  decided_by: row.decided_by,
  decided_at: row.decided_at?.toISOString() ?? null,
  version: row.version,
  updated_at: row.updated_at.toISOString(),
});

function listRoute(app: App, deps: Deps) {
  const query = z
    .object({ call_id: z.guid().optional(), case_id: z.guid().optional() })
    .refine((value) => Boolean(value.call_id) !== Boolean(value.case_id), {
      message: 'call_id_or_case_id',
    });
  const schema = {
    tags: ['cti'],
    querystring: query,
    response: { 200: z.object({ items: z.array(view) }) },
  };
  app.get('/cti/call-analyses', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
    const rows = await listCallAnalyses(deps.pool, actor.access, {
      callId: request.query.call_id ?? null,
      caseId: request.query.case_id ?? null,
    });
    for (const row of rows)
      await writeAudit(deps.pool, {
        tenant_id: row.tenant_id,
        actor_type: 'user',
        actor_id: actor.actorId,
        action: 'cti.call_analysis.read',
        entity_type: 'cti.call_analysis',
        entity_id: row.id,
        changes: { transcript_version: row.transcript_version },
        outcome: 'success',
        correlation_id: actor.correlationId,
      });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(toView) };
  });
}

const PROBLEMS = {
  not_ready: 'ANALYSIS_NOT_READY',
  decided: 'ALREADY_DECIDED',
  no_complaint: 'NO_COMPLAINT',
  linked: 'CALL_ALREADY_LINKED',
} as const;

function decisionRoute(app: App, deps: Deps) {
  const schema = {
    tags: ['cti'],
    params: z.object({ id: z.guid() }),
    headers: z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) }),
    body: z.strictObject({ decision: z.enum(['open_case', 'dismiss']) }),
    response: { 200: view },
  };
  app.post('/cti/call-analyses/:id/decision', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendProblem(request, reply, { status: 403, code: 'AUTHZ_DENIED' });
    const { decision } = request.body;
    if (decision === 'open_case' && !hasPermission(actor.access, CASE_CREATE))
      return sendDenied(deps.audit, request, reply, { status: 403, action: CASE_CREATE });
    const input = {
      id: request.params.id,
      version: Number(request.headers['if-match'].replace(/\D/gu, '')),
      decision,
    };
    const decided: Decided = await transaction(deps.pool, (tx) =>
      decideCallAnalysis(tx, actor, input),
    );
    if (decided.kind === 'done') {
      reply.header('etag', `"${decided.analysis.version}"`).header('cache-control', 'no-store');
      return toView(decided.analysis);
    }
    if (decided.kind === 'missing')
      return sendDenied(deps.audit, request, reply, { status: 404, action: RECORDING_VIEW });
    if (decided.kind === 'stale')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    return sendProblem(request, reply, { status: 409, code: PROBLEMS[decided.kind] });
  });
}

export function callAnalysisRoutes(deps: Deps): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, deps);
    decisionRoute(app, deps);
  };
}
