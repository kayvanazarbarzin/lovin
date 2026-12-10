// Reads behind the EVAL UI (T-410): `GET /eval/units` (units where the caller may create a suite),
// `GET /eval/runs?suite_id=` (a suite's newest runs), `GET /eval/runs/{id}/report` (gate verdict,
// judge means against the baseline, failed items) — both `eval.run.view` — and
// `GET /eval/runs/{id}/items` (labelling queue with answers; `eval.suite.edit`). Out of scope → 404.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { actorOf } from './changes.ts';
import { JUDGES, LABEL } from './labels.ts';
import type { EvalOptions } from './options.ts';
import { labelQueue, runReport } from './report.ts';
import { runView } from './run-routes.ts';
import { listRuns, toRunView, VIEW_RUN } from './runs.ts';
import { idParams } from './schemas.ts';
import { EDIT, findSuite, unitsForCreate } from './suites.ts';

const tags = ['eval'];
const judge = z.enum(JUDGES);
const scores = z.record(z.string(), z.int());

const reportView = z.object({
  run_id: z.guid(),
  baseline_run_id: z.guid().nullable(),
  gate: z.object({
    passed: z.boolean(),
    reasons: z.array(z.object({ code: z.string(), judge: judge.optional() })),
    cases: z.object({
      total: z.int(),
      done: z.int(),
      failed: z.int(),
      unfinished: z.int(),
      critical: z.int(),
    }),
    min_cases: z.int(),
    tolerance: z.number(),
    judges: z.array(
      z.object({
        judge,
        mean: z.number().nullable(),
        count: z.int(),
        baseline: z.number().nullable(),
        minimum: z.number().nullable(),
        passed: z.boolean(),
      }),
    ),
  }),
  failures: z.array(
    z.object({
      item_id: z.guid(),
      ordinal: z.int(),
      case_key: z.string(),
      status: z.string(),
      outcome: z.string().nullable(),
      critical: z.array(z.string()),
      error_code: z.string().nullable(),
      scores,
    }),
  ),
});

const queueView = z.object({
  run_id: z.guid(),
  judges: z.array(judge),
  items: z.array(
    z.object({
      item_id: z.guid(),
      ordinal: z.int(),
      case_key: z.string(),
      status: z.string(),
      outcome: z.string().nullable(),
      turns: z.array(z.object({ role: z.string(), content: z.string() })),
      expected: z.string(),
      answer: z.string().nullable(),
      scores,
      labels: z.array(
        z.object({ judge, verdict: z.enum(['pass', 'fail']), score: z.int().nullable() }),
      ),
    }),
  ),
});

function listRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const units = {
      tags,
      response: { 200: z.object({ items: z.array(z.object({ id: z.guid(), name: z.string() })) }) },
    };
    app.get(
      '/eval/units',
      { config: { permission: EDIT }, schema: units },
      async (request, reply) => {
        const actor = actorOf(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
        return { items: await unitsForCreate(options.pool, actor.access, actor.actorId) };
      },
    );
    const querystring = z.object({ suite_id: z.guid() });
    const runs = { tags, querystring, response: { 200: z.object({ items: z.array(runView) }) } };
    const config = { permission: VIEW_RUN } as const;
    app.get('/eval/runs', { config, schema: runs }, async (request, reply) => {
      const suite = await findSuite(options.pool, request.access as Access, {
        id: request.query.suite_id,
        permission: VIEW_RUN,
      });
      if (!suite)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW_RUN });
      return { items: (await listRuns(options.pool, suite.id)).map(toRunView) };
    });
  };
}

function runReadRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const report = { tags, params: idParams, response: { 200: reportView } };
    const view = { permission: VIEW_RUN } as const;
    app.get('/eval/runs/:id/report', { config: view, schema: report }, async (request, reply) => {
      const found = await runReport(options.pool, request.access as Access, request.params.id);
      if (!found)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW_RUN });
      return found;
    });
    const queue = { tags, params: idParams, response: { 200: queueView } };
    const label = { permission: LABEL } as const;
    app.get('/eval/runs/:id/items', { config: label, schema: queue }, async (request, reply) => {
      const found = await labelQueue(options.pool, request.access as Access, request.params.id);
      if (!found) return sendDenied(options.audit, request, reply, { status: 404, action: LABEL });
      return found;
    });
  };
}

export function reportRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoutes(options));
    await app.register(runReadRoutes(options));
  };
}
