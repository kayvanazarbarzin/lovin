// /eval/runs (T-405, AT-10): `POST /eval/runs` → 202 with the queued run (the eval-service works
// it); `GET /eval/runs/{id}` status and progress; `POST /eval/runs/{id}/pause|cancel|resume|retry`.
// Every route needs a token with the permission (no token → 401, none → 403, both before anything
// is stored); a suite outside the caller's scope → 404.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { MAX_CASES } from './cases.ts';
import { actorOf } from './changes.ts';
import type { EvalOptions } from './options.ts';
import { applyRunAction, RUN_ACTIONS, type RunAction } from './run-actions.ts';
import { startRun } from './run-start.ts';
import { findRun, START, toRunView, VIEW_RUN } from './runs.ts';
import { idParams } from './schemas.ts';

const tags = ['eval'];

const runCreate = z.object({
  suite_id: z.guid(),
  suite_version: z.int().min(1).optional(),
  rubric_version: z.int().min(1).optional(),
  target: z.record(z.string(), z.unknown()),
  budget: z
    .strictObject({
      tokens: z.int().min(1).max(1_000_000_000).optional(),
      items: z.int().min(1).max(MAX_CASES).optional(),
      seconds: z
        .int()
        .min(1)
        .max(7 * 86_400)
        .optional(),
    })
    .default({}),
  brand_id: z.guid().optional(),
});

export const runView = z.object({
  id: z.guid(),
  suite_id: z.guid(),
  suite_version: z.int(),
  rubric_version: z.int(),
  target: z.record(z.string(), z.unknown()),
  status: z.string(),
  stop_reason: z.string().nullable(),
  budget: z.record(z.string(), z.int()),
  tokens_used: z.int(),
  started_by: z.guid(),
  started_at: z.date().nullable(),
  finished_at: z.date().nullable(),
  created_at: z.date(),
  version: z.int(),
  progress: z.object({
    total: z.int(),
    queued: z.int(),
    running: z.int(),
    done: z.int(),
    failed: z.int(),
    passed: z.int(),
  }),
});

function startRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: START } as const;
    const schema = { tags, body: runCreate, response: { 202: runView } };
    app.post('/eval/runs', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: START });
      const { body } = request;
      const started = await transaction(options.pool, (tx) =>
        startRun(tx, actor, {
          suiteId: body.suite_id,
          suiteVersion: body.suite_version,
          rubricVersion: body.rubric_version,
          target: body.target,
          budget: body.budget,
          brandId: body.brand_id,
        }),
      );
      if ('run' in started) return reply.status(202).send(toRunView(started.run));
      if (started.status === 404)
        return sendDenied(options.audit, request, reply, { status: 404, action: START });
      return sendProblem(request, reply, started);
    });
  };
}

function readRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW_RUN } as const;
    const schema = { tags, params: idParams, response: { 200: runView } };
    app.get('/eval/runs/:id', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const run = await findRun(options.pool, access, {
        id: request.params.id,
        permission: VIEW_RUN,
      });
      if (!run) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW_RUN });
      return toRunView(run);
    });
  };
}

function actionRoute(options: EvalOptions, action: RunAction): FastifyPluginAsyncZod {
  return async (app) => {
    const { permission } = RUN_ACTIONS[action];
    const config = { permission } as const;
    const schema = { tags, params: idParams, response: { 200: runView } };
    app.post(`/eval/runs/:id/${action}`, { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 404, action: permission });
      const result = await transaction(options.pool, (tx) =>
        applyRunAction(tx, actor, { id: request.params.id, action }),
      );
      if ('run' in result) return toRunView(result.run);
      if (result.status === 404)
        return sendDenied(options.audit, request, reply, { status: 404, action: permission });
      return sendProblem(request, reply, result);
    });
  };
}

export function runRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(startRoute(options));
    await app.register(readRoute(options));
    for (const action of Object.keys(RUN_ACTIONS) as RunAction[])
      await app.register(actionRoute(options, action));
  };
}
