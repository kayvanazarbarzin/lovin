// Marketing API (ADR-008 §2, T-320): workspaces, campaigns and their touchpoints.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { campaignRoutes } from './campaign-routes.ts';
import type { MarketingOptions } from './options.ts';
import { workspaceRoutes } from './workspace-routes.ts';

export function marketingRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(workspaceRoutes(options));
    await app.register(campaignRoutes(options));
  };
}
