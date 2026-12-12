// SEO audit routes (T-512, MKT-010; behind `feature.marketing.seo`): `GET /marketing/seo/audit`
// lists the last audit of the public pages whose campaign the caller may view
// (`marketing.campaign.view`); `POST /marketing/seo/audit` re-runs the tenant's audit now
// (`marketing.campaign.edit`) and answers with the same list.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import type { MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import { auditReport, auditTenant, SEO_FEATURE, type AuditRow } from './seo.ts';

const tags = ['marketing'];
const finding = z.object({
  code: z.string(),
  severity: z.enum(['error', 'warning', 'notice']),
  value: z.number().optional(),
});
const report = z.object({
  audited_at: z.iso.datetime().nullable(),
  pages: z.array(
    z.object({
      lead_form_id: z.guid(),
      campaign_id: z.guid(),
      campaign_name: z.string(),
      form_title: z.string(),
      url: z.string(),
      title: z.string(),
      findings: z.array(finding),
    }),
  ),
});

const view = (rows: AuditRow[]) => ({
  audited_at: rows.length
    ? new Date(Math.max(...rows.map((row) => row.audited_at.getTime()))).toISOString()
    : null,
  pages: rows.map(({ audited_at: _at, ...row }) => row),
});

export function seoRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, response: { 200: report } };
    const read = { permission: VIEW, feature: SEO_FEATURE } as const;
    app.get('/marketing/seo/audit', { config: read, schema }, async (request) =>
      view(await auditReport(options.pool, request.access as Access)),
    );
    const write = { permission: EDIT, feature: SEO_FEATURE } as const;
    app.post('/marketing/seo/audit', { config: write, schema }, async (request) => {
      const access = request.access as Access;
      await transaction(options.pool, (tx) =>
        auditTenant(tx, { tenantId: access.tenantId, webUrl: options.webUrl }),
      );
      return view(await auditReport(options.pool, access));
    });
  };
}
