// EVAL API (ADR-009, T-402): golden sets and their versions.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { EvalOptions } from './options.ts';
import { suiteRoutes } from './suite-routes.ts';
import { versionRoutes } from './version-routes.ts';

export function evalRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(suiteRoutes(options));
    await app.register(versionRoutes(options));
  };
}
