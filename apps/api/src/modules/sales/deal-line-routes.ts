// Product lines of a deal (T-554): `GET /deals/{id}/lines` (`crm.deal.view`) and `PUT
// /deals/{id}/lines` (`crm.deal.edit`, If-Match: the set's version, 0 before the first save; stale =
// 412) inside the deal's scope (else 404 + audit), and `GET /sales/erp-products` (`crm.deal.edit`):
// the live synced ERP products to pick from. All answer 404 FEATURE_DISABLED while
// `feature.sales.erp` is off. 422: UNKNOWN_PRODUCT, PRODUCT_WITHOUT_PRICE, CURRENCY_MISMATCH,
// DUPLICATE_PRODUCT.
import type { Access } from '@lavin/authz';
import { inScope, recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  dealLines,
  dealLinesPut,
  DealLinesError,
  productFrom,
  readDealLines,
  saveDealLines,
} from './deal-lines.ts';
import { ERP_FEATURE } from './erp-connector.ts';

export interface DealLineRouteOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const params = z.object({ id: z.guid() });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,10}"?$/) });
const product = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string().nullable(),
  unit: z.string().nullable(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
});

/** The deal when the caller may `action` it, else null. */
async function dealFor(crm: CrmRepository, access: Access, id: string, action: 'view' | 'edit') {
  const recordId = recordIdOf(access.tenantId, 'deal', id);
  const record = recordId ? await crm.get(access, 'deal', recordId) : null;
  return record && (action === 'view' || inScope(access, 'crm.deal.edit', record)) ? record : null;
}

function readRoute(app: App, options: DealLineRouteOptions) {
  const config = { permission: 'crm.deal.view' as const, feature: ERP_FEATURE };
  const schema = { tags: ['sales'], params, response: { 200: dealLines } };
  app.get('/deals/:id/lines', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    const id = request.params.id.toLowerCase();
    if (!(await dealFor(options.crm, access, id, 'view')))
      return sendDenied(options.audit, request, reply, {
        status: 404,
        action: 'sales.deal_lines.view',
      });
    const view = await readDealLines(options.pool, access.tenantId, id);
    return reply.header('etag', `"${view.version}"`).send(view);
  });
}

function saveRoute(app: App, options: DealLineRouteOptions) {
  const config = { permission: 'crm.deal.edit' as const, feature: ERP_FEATURE };
  const schema = {
    tags: ['sales'],
    params,
    headers: ifMatch,
    body: dealLinesPut,
    response: { 200: dealLines },
  };
  app.put('/deals/:id/lines', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    const id = request.params.id.toLowerCase();
    if (!(await dealFor(options.crm, access, id, 'edit')))
      return sendDenied(options.audit, request, reply, {
        status: 404,
        action: 'sales.deal_lines.edit',
      });
    const version = Number(request.headers['if-match'].replace(/\D/g, ''));
    const save = { access, dealId: id, version, input: request.body, correlationId: request.id };
    const saved = await transaction(options.pool, (tx) => saveDealLines(tx, save)).catch(
      (error: unknown) => {
        if (error instanceof DealLinesError) return error;
        throw error;
      },
    );
    if (saved instanceof DealLinesError)
      return sendProblem(request, reply, { status: saved.status, code: saved.code });
    const view = await readDealLines(options.pool, access.tenantId, id);
    return reply.header('etag', `"${view.version}"`).send(view);
  });
}

function productRoute(app: App, options: DealLineRouteOptions) {
  const config = { permission: 'crm.deal.edit' as const, feature: ERP_FEATURE };
  const querystring = z.object({ q: z.string().trim().max(100).optional() });
  const schema = {
    tags: ['sales'],
    querystring,
    response: { 200: z.object({ items: z.array(product) }) },
  };
  app.get('/sales/erp-products', { config, schema }, async (request) => {
    const access = request.access as Access;
    const text = normalizePersian(request.query.q ?? '').replace(/[\\%_]/gu, '\\$&');
    const { rows } = await options.pool.query<{
      external_id: string;
      fields: Record<string, unknown>;
    }>(
      `SELECT external_id, fields FROM sale.erp_record
        WHERE tenant_id = $1 AND entity = 'product' AND NOT deleted
          AND ($2 = '' OR fields->>'name' ILIKE '%' || $2 || '%' OR fields->>'code' ILIKE '%' || $2 || '%')
        ORDER BY fields->>'name', external_id LIMIT 20`,
      [access.tenantId, text],
    );
    return { items: rows.map((row) => ({ id: row.external_id, ...productFrom(row) })) };
  });
}

export function dealLineRoutes(options: DealLineRouteOptions): FastifyPluginAsyncZod {
  return async (app) => {
    readRoute(app, options);
    saveRoute(app, options);
    productRoute(app, options);
  };
}
