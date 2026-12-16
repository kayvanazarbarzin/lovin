// ERP write routes (T-553, SALE-011): `POST /deals/{id}/erp-writes` (`crm.deal.edit` in the deal's
// edit scope; a won deal with product lines and a contact, else 409 DEAL_NOT_WON | NO_LINES |
// CONTACT_REQUIRED, and WRITE_OPEN while one is open or was sent), `GET /deals/{id}/erp-writes`
// (`crm.deal.view`), `GET /sales/erp-writes` (the approver's requests of a status) and `POST
// /sales/erp-writes/{id}/approve|reject` (`sales.erp_write.approve` on the deal as it is now and as
// it was asked; never the requester: 403 SELF_APPROVAL; 409 WRITE_NOT_PENDING). Out of scope = 404
// + audit. Everything answers 404 FEATURE_DISABLED while `feature.sales.erp_write` is off.
import type { Access } from '@lavin/authz';
import { inScope, recordIdOf, type CrmRecord, type CrmRepository } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { dealStageResolver } from '../crm/index.ts';
import { readDealLines } from './deal-lines.ts';
import {
  createErpWrite,
  dealErpWrites,
  decideErpWrite,
  ERP_WRITE_APPROVE,
  ERP_WRITE_FEATURE,
  ERP_WRITE_STATUSES,
  erpWrite,
  payloadOf,
  scopedErpWrites,
  type Decision,
  type WriteActor,
} from './erp-write-store.ts';

export interface ErpWriteRouteOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const params = z.object({ id: z.guid() });
const list = z.object({ items: z.array(erpWrite) });
const REQUEST = 'sales.erp_write.request';

async function liveRecord(
  crm: CrmRepository,
  access: Access,
  entity: 'deal' | 'contact',
  id: string,
) {
  const recordId = recordIdOf(access.tenantId, entity, id);
  return recordId ? crm.get(access, entity, recordId) : null;
}

async function isWon(pool: Pool, tenantId: string, deal: CrmRecord) {
  const { fields } = deal;
  const ref = {
    pipeline_key: String(fields['pipeline_key'] ?? ''),
    pipeline_version: Number(fields['pipeline_version'] ?? 0),
    stage: String(fields['stage'] ?? ''),
  };
  const resolve = await dealStageResolver(pool, tenantId, [ref]);
  return resolve(ref)?.outcome === 'won';
}

type Asked = 'not_found' | 'not_won' | 'no_lines' | 'no_contact' | 'open' | { id: string };

async function ask(
  options: ErpWriteRouteOptions,
  actor: WriteActor,
  dealId: string,
): Promise<Asked> {
  const { access } = actor;
  const deal = await liveRecord(options.crm, access, 'deal', dealId);
  if (!deal || !inScope(access, 'crm.deal.edit', deal)) return 'not_found';
  if (!(await isWon(options.pool, access.tenantId, deal))) return 'not_won';
  const lines = await readDealLines(options.pool, access.tenantId, dealId);
  if (lines.lines.length === 0) return 'no_lines';
  const contactId = deal.fields['contact_id'];
  const contact =
    typeof contactId === 'string'
      ? await liveRecord(options.crm, access, 'contact', contactId)
      : null;
  if (!contact || typeof contactId !== 'string' || !contact.fields['title']) return 'no_contact';
  const payload = payloadOf(deal, { id: contactId, record: contact }, lines);
  const id = await transaction(options.pool, (tx) =>
    createErpWrite(tx, actor, { dealId, deal, payload }),
  );
  return id ? { id } : 'open';
}

const CONFLICTS = {
  not_won: 'DEAL_NOT_WON',
  no_lines: 'NO_LINES',
  no_contact: 'CONTACT_REQUIRED',
  open: 'WRITE_OPEN',
} as const;

function actorOf(request: FastifyRequest): WriteActor | null {
  const access = request.access as Access;
  return access.userId ? { access, userId: access.userId, correlationId: request.id } : null;
}

function requestRoute(app: App, options: ErpWriteRouteOptions) {
  const config = { permission: 'crm.deal.edit' as const, feature: ERP_WRITE_FEATURE };
  const schema = { tags: ['sales'], params, response: { 201: erpWrite } };
  app.post('/deals/:id/erp-writes', { config, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: REQUEST });
    const dealId = request.params.id.toLowerCase();
    const asked = await ask(options, actor, dealId);
    if (asked === 'not_found')
      return sendDenied(options.audit, request, reply, { status: 404, action: REQUEST });
    if (typeof asked === 'string')
      return sendProblem(request, reply, { status: 409, code: CONFLICTS[asked] });
    const made = (await dealErpWrites(options.pool, actor.access, dealId)).find(
      (item) => item.id === asked.id,
    );
    if (!made) throw new Error('new ERP write not readable');
    return reply.code(201).send(made);
  });
}

function dealListRoute(app: App, options: ErpWriteRouteOptions) {
  const config = { permission: 'crm.deal.view' as const, feature: ERP_WRITE_FEATURE };
  const schema = { tags: ['sales'], params, response: { 200: list } };
  app.get('/deals/:id/erp-writes', { config, schema }, async (request, reply) => {
    const access = request.access as Access;
    const dealId = request.params.id.toLowerCase();
    if (!(await liveRecord(options.crm, access, 'deal', dealId)))
      return sendDenied(options.audit, request, reply, {
        status: 404,
        action: 'sales.erp_write.view',
      });
    return { items: await dealErpWrites(options.pool, access, dealId) };
  });
}

function approverListRoute(app: App, options: ErpWriteRouteOptions) {
  const config = { permission: ERP_WRITE_APPROVE, feature: ERP_WRITE_FEATURE };
  const querystring = z.object({ status: z.enum(ERP_WRITE_STATUSES).default('pending') });
  const schema = { tags: ['sales'], querystring, response: { 200: list } };
  app.get('/sales/erp-writes', { config, schema }, async (request) => {
    const access = request.access as Access;
    return { items: await scopedErpWrites(options.pool, access, { status: request.query.status }) };
  });
}

/** The approver may still act on the deal as it is now (its owner or team may have changed). */
async function dealStillInScope(options: ErpWriteRouteOptions, access: Access, id: string) {
  const { rows } = await options.pool.query<{ deal_id: string }>(
    'SELECT deal_id FROM sale.erp_write WHERE tenant_id = $1 AND id = $2',
    [access.tenantId, id],
  );
  const dealId = rows[0]?.deal_id;
  const deal = dealId ? await liveRecord(options.crm, access, 'deal', dealId) : null;
  return deal !== null && inScope(access, ERP_WRITE_APPROVE, deal);
}

async function decide(
  options: ErpWriteRouteOptions,
  input: { request: FastifyRequest<{ Params: { id: string } }>; reply: FastifyReply },
  decision: Decision,
) {
  const { request, reply } = input;
  const action = `sales.erp_write.${decision.approve ? 'approve' : 'reject'}`;
  const actor = actorOf(request);
  const id = request.params.id.toLowerCase();
  if (!actor || !(await dealStillInScope(options, actor.access, id)))
    return sendDenied(options.audit, request, reply, { status: actor ? 404 : 403, action });
  const outcome = await transaction(options.pool, (tx) =>
    decideErpWrite(tx, actor, { id, decision }),
  );
  if (outcome === 'not_found')
    return sendDenied(options.audit, request, reply, { status: 404, action });
  if (outcome === 'self')
    return sendDenied(options.audit, request, reply, {
      status: 403,
      action,
      code: 'SELF_APPROVAL',
    });
  if (outcome === 'not_pending')
    return sendProblem(request, reply, { status: 409, code: 'WRITE_NOT_PENDING' });
  const status = decision.approve ? 'approved' : 'rejected';
  const [view] = await scopedErpWrites(options.pool, actor.access, { status, id });
  return view;
}

function decideRoutes(app: App, options: ErpWriteRouteOptions) {
  const config = { permission: ERP_WRITE_APPROVE, feature: ERP_WRITE_FEATURE };
  const schema = { tags: ['sales'], params, response: { 200: erpWrite } };
  app.post('/sales/erp-writes/:id/approve', { config, schema }, (request, reply) =>
    decide(options, { request, reply }, { approve: true }),
  );
  const body = z.strictObject({ reason: z.string().trim().min(1).max(500) });
  app.post(
    '/sales/erp-writes/:id/reject',
    { config, schema: { ...schema, body } },
    (request, reply) =>
      decide(options, { request, reply }, { approve: false, reason: request.body.reason }),
  );
}

export function erpWriteRoutes(options: ErpWriteRouteOptions): FastifyPluginAsyncZod {
  return async (app) => {
    requestRoute(app, options);
    dealListRoute(app, options);
    approverListRoute(app, options);
    decideRoutes(app, options);
  };
}
