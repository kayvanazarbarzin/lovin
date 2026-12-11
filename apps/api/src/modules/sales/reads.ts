// Staff reads for the deal page (T-542, owner-approved, additive): a deal's quotes and contracts
// (the latest version of each), a document's version history and a version's PDF. Access is as
// for the other document routes: the deal and each document record are read from the CRM in the
// caller's scope, and a kind of document is listed only with its own view grant.
import { hasPermission } from '@lavin/authz';
import { recordAggregateId, recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { accessible, DocumentError, missing, type Caller, type Options } from './documents.ts';
import { FIELDS, latest, MATCH, type Snapshot } from './versions.ts';
import { caller, documentView, view } from './view.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const config = { permission: 'authenticated' } as const;
const tags = ['sales'];
const KINDS = ['quote', 'contract'] as const;

async function dealDocuments(options: Options, user: Caller, dealId: string) {
  const { access } = user;
  const ref = recordIdOf(access.tenantId, 'deal', dealId);
  if (!ref || !(await options.crm.get(access, 'deal', ref))) return missing();
  const ids: string[] = [];
  for (const kind of KINDS) {
    if (!hasPermission(access, `crm.${kind}.view`)) continue;
    const page = await options.crm.list(access, kind, { filters: { deal_id: dealId }, limit: 100 });
    ids.push(...page.items.map((record) => recordAggregateId(access.tenantId, kind, record.id)));
  }
  const { rows } = await options.pool.query<Snapshot>(
    `SELECT DISTINCT ON (document_id) ${FIELDS} FROM sale.document_version
      WHERE tenant_id=$1 AND document_id = ANY($2::uuid[]) ORDER BY document_id, version DESC`,
    [access.tenantId, ids],
  );
  return rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
}

const historyItem = documentView.extend({
  pdf_ready: z.boolean(),
  link_expires_at: z.iso.datetime().nullable(),
  accepted_at: z.iso.datetime().nullable(),
});
type HistoryRow = Snapshot & { pdf_ready: boolean; accepted_at: Date | null };

async function history(options: Options, user: Caller, id: string) {
  const tenant = user.access.tenantId;
  await accessible(options, user, await latest(options.pool, tenant, id), 'view');
  const { rows } = await options.pool.query<HistoryRow>(
    `SELECT ${FIELDS}, pdf IS NOT NULL AS pdf_ready, accepted_at FROM sale.document_version
      WHERE tenant_id=$1 AND document_id=$2 ORDER BY version DESC`,
    [tenant, id],
  );
  return rows.map((row) => ({
    ...view(row),
    pdf_ready: row.pdf_ready,
    link_expires_at: row.expires_at?.toISOString() ?? null,
    accepted_at: row.accepted_at?.toISOString() ?? null,
  }));
}

function lists(app: App, options: Options) {
  app.get(
    '/deals/:id/documents',
    {
      config: { permission: 'crm.deal.view' },
      schema: {
        tags,
        params: z.object({ id: z.guid() }),
        response: { 200: z.object({ items: z.array(documentView) }) },
      },
    },
    async (req) => ({
      items: (await dealDocuments(options, caller(req), req.params.id)).map(view),
    }),
  );
  app.get(
    '/sales/documents/:id/versions',
    {
      config,
      schema: {
        tags,
        params: z.object({ id: z.guid() }),
        response: { 200: z.object({ items: z.array(historyItem) }) },
      },
    },
    async (req) => ({ items: await history(options, caller(req), req.params.id) }),
  );
}

function pdfs(app: App, options: Options) {
  const params = z.object({ id: z.guid(), version: z.coerce.number().int().min(1).max(100000) });
  app.get(
    '/sales/documents/:id/versions/:version/pdf',
    { config, schema: { tags, params } },
    async (req, reply) => {
      const user = caller(req);
      const { id, version } = req.params;
      const tenant = user.access.tenantId;
      await accessible(options, user, await latest(options.pool, tenant, id), 'view');
      const { rows } = await options.pool.query<{ pdf: Buffer | null }>(
        `SELECT pdf FROM sale.document_version WHERE ${MATCH}`,
        [tenant, id, version],
      );
      if (!rows[0]) return missing();
      if (!rows[0].pdf) throw new DocumentError(409, 'DOCUMENT_PDF_NOT_READY');
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', `inline; filename="document-${version}.pdf"`)
        .type('application/pdf')
        .send(rows[0].pdf);
    },
  );
}

export function documentReads(app: App, options: Options) {
  lists(app, options);
  pdfs(app, options);
}
