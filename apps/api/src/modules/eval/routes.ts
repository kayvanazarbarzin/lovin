// EVAL API (ADR-009): golden sets and their versions (T-402), answers for the eval-service's
// chat targets (T-403), rubric versions (T-404), runs (T-405), baselines (T-406), RAG diagnostics
// (T-408), human labels and judge agreement (T-409), reads behind the EVAL UI (T-410), production
// quality by cohort (T-524).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { answerRoute } from './answer-route.ts';
import { baselineRoutes } from './baseline-routes.ts';
import { diagnosticsRoutes } from './diagnostics-routes.ts';
import { labelRoutes } from './label-routes.ts';
import { reportRoutes } from './report-routes.ts';
import type { EvalOptions } from './options.ts';
import { productionRoutes } from './production-routes.ts';
import { rubricRoutes } from './rubric-routes.ts';
import { runRoutes } from './run-routes.ts';
import { suiteRoutes } from './suite-routes.ts';
import { versionRoutes } from './version-routes.ts';

export function evalRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(suiteRoutes(options));
    await app.register(versionRoutes(options));
    await app.register(answerRoute(options));
    await app.register(rubricRoutes(options));
    await app.register(runRoutes(options));
    await app.register(baselineRoutes(options));
    await app.register(diagnosticsRoutes(options));
    await app.register(labelRoutes(options));
    await app.register(reportRoutes(options));
    await app.register(productionRoutes(options));
  };
}
