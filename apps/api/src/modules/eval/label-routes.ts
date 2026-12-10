// Human labels and judge calibration (PRD EVL-007, T-409):
// `POST /eval/runs/{id}/items/{itemId}/labels` (`eval.suite.edit`) appends a person's verdict on one
// judge's question; `GET /eval/runs/{id}/agreement` (`eval.run.view`) reports judge/human agreement
// per judge with Cohen's kappa and the disagreements.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { runAgreement } from './agreement.ts';
import { actorOf } from './changes.ts';
import { addLabel, JUDGES, LABEL, labelBody } from './labels.ts';
import type { EvalOptions } from './options.ts';
import { VIEW_RUN } from './runs.ts';
import { idParams } from './schemas.ts';

const tags = ['eval'];
const verdict = z.enum(['pass', 'fail']);
const judge = z.enum(JUDGES);

const labelView = z.object({
  id: z.guid(),
  run_item_id: z.guid(),
  judge,
  verdict,
  score: z.int().nullable(),
  note: z.string(),
  created_by: z.guid(),
  created_at: z.date(),
});
const disagreement = z.object({
  item_id: z.guid(),
  ordinal: z.int(),
  case_key: z.string(),
  judge_score: z.int(),
  judge_verdict: verdict,
  human_verdict: verdict,
  human_score: z.int().nullable(),
  note: z.string(),
  labelled_by: z.guid(),
  labelled_at: z.date(),
});
const agreementView = z.object({
  run_id: z.guid(),
  judges: z.array(
    z.object({
      judge,
      pass_at: z.int(),
      pairs: z.int(),
      agreed: z.int(),
      agreement: z.number().nullable(),
      kappa: z.number().nullable(),
      disagreements: z.array(disagreement),
    }),
  ),
  unpaired_labels: z.int(),
});

function labelRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: LABEL } as const;
    const params = z.object({ id: z.guid(), itemId: z.guid() });
    const schema = { tags, params, body: labelBody, response: { 201: labelView } };
    app.post('/eval/runs/:id/items/:itemId/labels', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: LABEL });
      const { id, itemId } = request.params;
      const result = await transaction(options.pool, (tx) =>
        addLabel(tx, actor, { runId: id, itemId, body: request.body }),
      );
      if ('label' in result) return reply.status(201).send(result.label);
      if (!('code' in result))
        return sendDenied(options.audit, request, reply, { status: 404, action: LABEL });
      return sendProblem(request, reply, result);
    });
  };
}

function agreementRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW_RUN } as const;
    const schema = { tags, params: idParams, response: { 200: agreementView } };
    app.get('/eval/runs/:id/agreement', { config, schema }, async (request, reply) => {
      const report = await runAgreement(options.pool, request.access as Access, request.params.id);
      if (!report)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW_RUN });
      return report;
    });
  };
}

export function labelRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(labelRoute(options));
    await app.register(agreementRoute(options));
  };
}
