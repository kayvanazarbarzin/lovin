// GET /eval/runs/{id}/diagnostics (T-408, PRD EVL-006): label counts, root causes and per-item
// diagnostics of a run the caller may view (`eval.run.view`, the suite's scope). Needs the
// embedder (503 AI_NOT_CONFIGURED without it); a run whose principal may no longer retrieve
// knowledge is refused (409 PRINCIPAL_CANNOT_RETRIEVE) rather than diagnosed without retrieval.
import { AuthzDeniedError, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { LABELS } from './diagnostics.ts';
import { runDiagnostics } from './diagnostics-load.ts';
import type { EvalOptions } from './options.ts';
import { VIEW_RUN } from './runs.ts';
import { idParams } from './schemas.ts';

const label = z.enum(LABELS);
const documentRef = z.object({ document_id: z.guid(), title: z.string() });
const counts = z.record(label, z.int());
const itemView = z.object({
  item_id: z.guid(),
  ordinal: z.int(),
  case_key: z.string(),
  labels: z.array(label),
  root_cause: label.nullable(),
  top_similarity: z.number().nullable(),
  grounded: z.array(documentRef),
  missing_sources: z.array(documentRef),
  hidden_expected: z.int(),
  stale_sources: z.array(documentRef.extend({ cited_version: z.int(), current_version: z.int() })),
  faithfulness_score: z.int().nullable(),
});
const diagnosticsView = z.object({
  run_id: z.guid(),
  principal: z.enum(['starter', 'responder']),
  computed_at: z.date(),
  diagnosed: z.int(),
  not_diagnosed: z.int(),
  counts,
  root_causes: counts,
  items: z.array(itemView),
});

export function diagnosticsRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW_RUN } as const;
    const schema = { tags: ['eval'], params: idParams, response: { 200: diagnosticsView } };
    app.get('/eval/runs/:id/diagnostics', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const embed = options.assist?.embed;
      if (!embed) return sendProblem(request, reply, { status: 503, code: 'AI_NOT_CONFIGURED' });
      try {
        const deps = { pool: options.pool, embed };
        const found = await runDiagnostics(deps, access, request.params.id);
        if (!found)
          return sendDenied(options.audit, request, reply, { status: 404, action: VIEW_RUN });
        return found;
      } catch (error) {
        if (!(error instanceof AuthzDeniedError)) throw error;
        return sendProblem(request, reply, { status: 409, code: 'PRINCIPAL_CANNOT_RETRIEVE' });
      }
    });
  };
}
