// Marketing API (ADR-008 §2, T-320, T-322): workspaces, campaigns, their touchpoints and segments.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { campaignRoutes } from './campaign-routes.ts';
import type { MarketingOptions } from './options.ts';
import { segmentRoutes } from './segment-routes.ts';
import { workspaceRoutes } from './workspace-routes.ts';

export function marketingRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(workspaceRoutes(options));
    await app.register(campaignRoutes(options));
    await app.register(segmentRoutes(options));
  };
}
