// Rubric versions (T-404): `GET /eval/suites/{id}/rubrics` and `/rubrics/{number}` for whoever may
// view the suite; `POST /eval/suites/{id}/rubrics` (`eval.rubric.manage`) saves the next immutable
// version. A rubric that does not validate → 422 `INVALID_RUBRIC` with `/rubric/<path>` errors and
// nothing stored; Safety is always judged and always critical. `calibration_run_id` names the labelled
// run of the same suite a calibrated version came from (T-409), else 422 `UNKNOWN_CALIBRATION`.
import type { Access } from '@lavin/authz';
import { rubricSchema } from '@lavin/eval-service';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { actorOf } from './changes.ts';
import type { EvalOptions } from './options.ts';
import { listRubrics, MANAGE, readRubric, saveRubric } from './rubrics.ts';
import { idParams, versionParams } from './schemas.ts';
import { findSuite, VIEW } from './suites.ts';

const tags = ['eval'];

const rubricCreate = z.object({
  rubric: z.record(z.string(), z.unknown()),
  note: z.string().trim().max(500).default(''),
  calibration_run_id: z.guid().optional(),
});

const rubricView = z.object({
  id: z.guid(),
  suite_id: z.guid(),
  number: z.int(),
  note: z.string(),
  rubric: z.record(z.string(), z.unknown()),
  calibration_run_id: z.guid().nullable(),
  created_by: z.guid(),
  created_at: z.date(),
});

function createRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: MANAGE } as const;
    const schema = { tags, params: idParams, body: rubricCreate, response: { 201: rubricView } };
    app.post('/eval/suites/:id/rubrics', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      const parsed = rubricSchema.safeParse(request.body.rubric);
      if (!parsed.success) {
        const errors = parsed.error.issues.map((issue) => ({
          path: ['/rubric', ...issue.path.map(String)].join('/'),
          message: issue.message,
        }));
        return sendProblem(request, reply, { status: 422, code: 'INVALID_RUBRIC', errors });
      }
      const { note, calibration_run_id: calibrationRunId } = request.body;
      const saved = await transaction(options.pool, (tx) =>
        saveRubric(tx, actor, {
          suiteId: request.params.id,
          rubric: parsed.data,
          note,
          calibrationRunId,
        }),
      );
      if (!saved) return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      if ('rubric' in saved) return reply.status(201).send(saved.rubric);
      return sendProblem(request, reply, saved);
    });
  };
}

function readRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const visible = (access: Access, id: string) =>
      findSuite(options.pool, access, { id, permission: VIEW });
    const list = { tags, params: idParams, response: { 200: z.array(rubricView) } };
    app.get('/eval/suites/:id/rubrics', { config, schema: list }, async (request, reply) => {
      const suite = await visible(request.access as Access, request.params.id);
      if (!suite) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return listRubrics(options.pool, suite.id);
    });
    const one = { tags, params: versionParams, response: { 200: rubricView } };
    app.get('/eval/suites/:id/rubrics/:number', { config, schema: one }, async (request, reply) => {
      const suite = await visible(request.access as Access, request.params.id);
      if (!suite) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const found = await readRubric(options.pool, {
        suiteId: suite.id,
        number: request.params.number,
      });
      if (!found) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      return found;
    });
  };
}

export function rubricRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(readRoutes(options));
  };
}
