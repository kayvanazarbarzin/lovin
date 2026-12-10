// Suite baselines (T-406): `GET /eval/suites/{id}/baseline` (the current one, for whoever may view
// the suite) and `POST /eval/suites/{id}/baseline` (`eval.release.approve`) to approve a run as the
// new baseline. A suite outside the caller's scope → 404 (audited).
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { APPROVE, approveBaseline, currentBaseline } from './baseline.ts';
import { actorOf } from './changes.ts';
import type { EvalOptions } from './options.ts';
import { idParams } from './schemas.ts';
import { findSuite, VIEW } from './suites.ts';

const tags = ['eval'];
const PATH = '/eval/suites/:id/baseline';

const baselineApprove = z.object({
  run_id: z.guid(),
  note: z.string().trim().max(500).default(''),
});

const baselineView = z.object({
  id: z.guid(),
  suite_id: z.guid(),
  run_id: z.guid(),
  approved_by: z.guid(),
  note: z.string(),
  created_at: z.date(),
});

function readRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const schema = { tags, params: idParams, response: { 200: baselineView } };
    app.get(PATH, { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const suite = await findSuite(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!suite) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const baseline = await currentBaseline(options.pool, {
        tenantId: access.tenantId,
        suiteId: suite.id,
      });
      return baseline ?? sendProblem(request, reply, { status: 404, code: 'NO_BASELINE' });
    });
  };
}

function approveRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: APPROVE } as const;
    const schema = {
      tags,
      params: idParams,
      body: baselineApprove,
      response: { 201: baselineView },
    };
    app.post(PATH, { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 404, action: APPROVE });
      const result = await transaction(options.pool, (tx) =>
        approveBaseline(tx, actor, {
          suiteId: request.params.id,
          runId: request.body.run_id,
          note: request.body.note,
        }),
      );
      if ('baseline' in result) return reply.status(201).send(result.baseline);
      if (result.status === 404)
        return sendDenied(options.audit, request, reply, { status: 404, action: APPROVE });
      return sendProblem(request, reply, result);
    });
  };
}

export function baselineRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoute(options));
    await app.register(approveRoute(options));
  };
}
