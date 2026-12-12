// Keyword mapping and the sitemap (T-513, MKT-010; behind `feature.marketing.seo`):
// `GET /marketing/seo/keywords` — per public page in the caller's campaign view scope its
// keywords, cannibalisation warnings and internal-link suggestions (computed over every public
// page of the tenant); `PUT /marketing/seo/pages/{id}/keywords` replaces a page's keywords
// (`marketing.campaign.edit` on its campaign, audited); `GET /public/marketing/sitemap.xml`
// (public, rate limited) serves the installation tenant's sitemap or one of its pages.
import type { Access } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { clientRateLimit } from '../../rate-limit.ts';
import { writeAudit } from '../audit/index.ts';
import { campaignScope, findCampaign } from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import { contentPages, pageBase, SEO_FEATURE } from './seo.ts';
import { keywordAnalysis, normalizeKeyword, type KeywordRow } from './seo-keywords.ts';
import { sitemapDocument } from './seo-sitemap.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['marketing'];

const mapping = z.object({
  items: z.array(
    z.object({
      lead_form_id: z.guid(),
      url: z.string(),
      keywords: z.array(z.string()),
      warnings: z.array(z.object({ keyword: z.string(), urls: z.array(z.string()) })),
      suggestions: z.array(z.object({ keyword: z.string(), url: z.string() })),
    }),
  ),
});

async function analysis(options: MarketingOptions, access: Access) {
  const base = await pageBase(options.pool, access.tenantId, options.webUrl);
  const pages = await contentPages(options.pool, access.tenantId, base);
  const { rows } = await options.pool.query<KeywordRow>(
    'SELECT lead_form_id, keyword FROM mktg.seo_keyword WHERE tenant_id = $1',
    [access.tenantId],
  );
  const scope = campaignScope(access, VIEW, 3);
  const { rows: visible } = await options.pool.query<{ id: string }>(
    `SELECT f.id FROM mktg.lead_form f JOIN mktg.campaign c ON c.id = f.campaign_id
      WHERE f.tenant_id = $1 AND f.id = ANY ($2::uuid[]) AND ${scope.text}`,
    [access.tenantId, pages.map((page) => page.id), ...scope.values],
  );
  const allowed = new Set(visible.map((row) => row.id));
  return {
    items: keywordAnalysis(pages, rows).filter((item) => allowed.has(item.lead_form_id)),
  };
}

function keywordRoutes(app: App, options: MarketingOptions) {
  const read = { permission: VIEW, feature: SEO_FEATURE } as const;
  app.get(
    '/marketing/seo/keywords',
    { config: read, schema: { tags, response: { 200: mapping } } },
    async (request) => analysis(options, request.access as Access),
  );
  const body = z.object({ keywords: z.array(z.string().trim().min(1).max(100)).max(20) });
  const schema = { tags, params: z.object({ id: z.guid() }), body, response: { 200: mapping } };
  const write = { permission: EDIT, feature: SEO_FEATURE } as const;
  app.put(
    '/marketing/seo/pages/:id/keywords',
    { config: write, schema },
    async (request, reply) => {
      const actor = actorOf(request);
      const saved =
        actor && (await saveKeywords(options, actor, request.params.id, request.body.keywords));
      if (!saved) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      return analysis(options, actor.access);
    },
  );
}

async function saveKeywords(
  options: MarketingOptions,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  formId: string,
  given: string[],
) {
  const keywords = [...new Set(given.map(normalizeKeyword).filter(Boolean))];
  return transaction(options.pool, async (tx) => {
    const { rows } = await tx.query<{ campaign_id: string }>(
      'SELECT campaign_id FROM mktg.lead_form WHERE id = $1 AND tenant_id = $2',
      [formId, actor.access.tenantId],
    );
    const campaign =
      rows[0] &&
      (await findCampaign(tx, actor.access, { id: rows[0].campaign_id, permission: EDIT }));
    if (!campaign) return false;
    await tx.query('DELETE FROM mktg.seo_keyword WHERE tenant_id = $1 AND lead_form_id = $2', [
      actor.access.tenantId,
      formId,
    ]);
    for (const keyword of keywords)
      await tx.query(
        `INSERT INTO mktg.seo_keyword (tenant_id, lead_form_id, keyword, created_by)
         VALUES ($1, $2, $3, $4)`,
        [actor.access.tenantId, formId, keyword, actor.actorId],
      );
    await writeAudit(tx, {
      tenant_id: actor.access.tenantId,
      actor_type: 'user',
      actor_id: actor.actorId,
      action: EDIT,
      entity_type: 'marketing.lead_form',
      entity_id: formId,
      changes: { fields: ['seo_keywords'] },
      outcome: 'success',
      correlation_id: actor.correlationId,
    });
    return true;
  });
}

function sitemapRoute(app: App, options: MarketingOptions) {
  const admit = clientRateLimit({ perMinute: 60 });
  const querystring = z.object({ page: z.coerce.number().int().min(1).max(10_000).optional() });
  const schema = { tags, security: [], querystring };
  const config = { permission: 'public' as const };
  app.get('/public/marketing/sitemap.xml', { config, schema }, async (request, reply) => {
    if (!admit(request.ip))
      return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
    const tenantId = options.tenantId;
    const on = tenantId ? await isFeatureEnabled(options.pool, tenantId, SEO_FEATURE) : false;
    if (!tenantId || !on) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
    const base = await pageBase(options.pool, tenantId, options.webUrl);
    const pages = await contentPages(options.pool, tenantId, base);
    const entries = pages.map((page) => ({ loc: page.facts.canonical, lastmod: page.lastmod }));
    const document = sitemapDocument({ entries, base, page: request.query.page ?? null });
    if (!document) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
    return reply.header('content-type', 'application/xml; charset=utf-8').send(document);
  });
}

export function seoKeywordRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    keywordRoutes(app, options);
    sitemapRoute(app, options);
  };
}
