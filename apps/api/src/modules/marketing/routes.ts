// Marketing API (ADR-008 §2, T-320, T-322, T-321): workspaces, campaigns, their touchpoints and
// segments, short links and lead forms, the public routes behind printed links and forms, and the
// performance of published content (T-327), campaign costs and the ROI report (T-329), ad spend
// sources and the ad report (T-505), ad platform connectors (T-508), attribution models (T-506), A/B experiments (T-510), the SEO audit (T-512), keywords and sitemap (T-513), nurture programs (T-514).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { adConnectorRoutes } from './ad-connector-routes.ts';
import { adReportRoutes } from './ad-report-routes.ts';
import { adRoutes } from './ad-routes.ts';
import { attributionRoutes } from './attribution-routes.ts';
import { experimentAdminRoutes } from './experiment-routes.ts';
import { nurtureRoutes } from './nurture-routes.ts';
import { publishSlotRoutes } from './publish-slot-routes.ts';
import { suggestionRoutes } from './suggestion-routes.ts';
import { seoKeywordRoutes } from './seo-keyword-routes.ts';
import { seoRoutes } from './seo-routes.ts';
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
    await app.register(adRoutes(options));
    await app.register(adReportRoutes(options));
    if (options.connectors) await app.register(adConnectorRoutes(options, options.connectors));
    await app.register(attributionRoutes(options));
    await app.register(experimentAdminRoutes(options));
    await app.register(seoRoutes(options));
    await app.register(seoKeywordRoutes(options));
    await app.register(nurtureRoutes(options));
    await app.register(suggestionRoutes(options));
    await app.register(publishSlotRoutes(options));
  };
}
