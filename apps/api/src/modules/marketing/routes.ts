// Marketing API (ADR-008 §2, T-320, T-322, T-321): workspaces, campaigns, their touchpoints and
// segments, short links and lead forms, the public routes behind printed links and forms, and the
// performance of published content (T-327), campaign costs and the ROI report (T-329).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { campaignRoutes } from './campaign-routes.ts';
import { contentMetricRoutes } from './content-metric-routes.ts';
import { costRoutes } from './cost-routes.ts';
import { leadFormRoutes } from './lead-form-routes.ts';
import type { MarketingOptions } from './options.ts';
import { publicMarketingRoutes } from './public-routes.ts';
import { roiRoutes } from './roi-routes.ts';
import { segmentRoutes } from './segment-routes.ts';
import { shortLinkRoutes } from './short-link-routes.ts';
import { workspaceRoutes } from './workspace-routes.ts';

export function marketingRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(workspaceRoutes(options));
    await app.register(campaignRoutes(options));
    await app.register(segmentRoutes(options));
    await app.register(shortLinkRoutes(options));
    await app.register(leadFormRoutes(options));
    await app.register(publicMarketingRoutes(options));
    await app.register(contentMetricRoutes(options));
    await app.register(costRoutes(options));
    await app.register(roiRoutes(options));
  };
}
