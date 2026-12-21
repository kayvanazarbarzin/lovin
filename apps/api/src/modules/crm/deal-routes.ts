// /deals (SALE-005/006, T-109): create on the published pipeline version, read, guarded stage moves
// (`crm.deal.transition`: 409 with the reason, 412 when stale) and the deal board. Out of scope is
// 404 + audit, as for leads. A new deal may link only a lead, contact or account its creator can
// see (else 422, T-329/T-577).
import type { Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { labelIn } from '@lavin/settings';
import { userLocale } from '../orgs/index.ts';
import { dealBoard } from './deal-board.ts';
import { dealEditRoute } from './deal-edit.ts';
import { ownerName } from './owner-name.ts';
import { createDeal, moveDeal } from './deal-service.ts';
import { deal, dealCreate, pipelinesAt, toDeal } from './deals.ts';
import type { CrmOptions } from './options.ts';
import { idParams } from './schema.ts';

const move = z.strictObject({
  target_stage_id: z.string().max(40),
  expected_version: z.int().nonnegative(),
  lost_reason: z.string().trim().min(1).max(500).optional(),
  note: z.string().trim().min(1).max(2000).optional(),
});
const card = z.object({
  id: z.guid(),
  title: z.string(),
  amount: z.number().nullable(),
  owner_id: z.guid().nullable(),
  owner_name: z.string().nullable(),
  stage_id: z.string(),
  pipeline_version: z.int(),
  allowed_targets: z.array(z.string()),
  version: z.int(),
});
const board = z.object({
  id: z.string(),
  name: z.string(),
  version: z.int(),
  columns: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      probability: z.int(),
      outcome: z.enum(['won', 'lost']).nullable(),
      deals: z.array(card),
    }),
  ),
});

function createRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.deal.create' as const };
    app.post(
      '/deals',
      { config, schema: { tags: ['crm'], body: dealCreate, response: { 201: deal } } },
      async (request, reply) => {
        const record = await createDeal(options, request, request.body);
        if (typeof record === 'string')
          return sendProblem(request, reply, { status: 422, code: record });
        if (!record)
          return sendDenied(options.audit, request, reply, {
            status: 403,
            action: 'crm.deal.create',
          });
        return reply
          .code(201)
          .header('etag', `"${record.revision}"`)
          .send(toDeal(request.access as Access, record));
      },
    );
  };
}

function readRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.deal.view' as const };
    const boardParams = z.strictObject({ pipelineKey: z.string().max(40) });
    app.get(
      '/deals/boards/:pipelineKey',
      { config, schema: { tags: ['crm'], params: boardParams, response: { 200: board } } },
      async (request, reply) => {
        const found = await dealBoard(
          options.pool,
          request.access as Access,
          request.params.pipelineKey,
          await userLocale(options.pool, request.access as Access),
        );
        return found ?? sendProblem(request, reply, { status: 404, code: 'UNKNOWN_PIPELINE' });
      },
    );
    app.get(
      '/deals/:id',
      { config, schema: { tags: ['crm'], params: idParams, response: { 200: deal } } },
      async (request, reply) => {
        const access = request.access as Access;
        const recordId = recordIdOf(access.tenantId, 'deal', request.params.id);
        const record = recordId ? await options.crm.get(access, 'deal', recordId) : null;
        if (!record)
          return sendDenied(options.audit, request, reply, {
            status: 404,
            action: 'crm.deal.view',
          });
        const found = toDeal(access, record);
        found.owner_name = await ownerName(options.pool, access.tenantId, found.owner_id);
        return reply.header('etag', `"${record.revision}"`).send(found);
      },
    );
  };
}

const pipelineList = z.object({ items: z.array(z.object({ key: z.string(), name: z.string() })) });

/** GET /deals/boards (T-541): the published pipelines' keys and names, for the board picker. */
function pipelineListRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.deal.view' as const };
    const schema = { tags: ['crm'], response: { 200: pipelineList } };
    app.get('/deals/boards', { config, schema }, async (request) => {
      const access = request.access as Access;
      const [published, locale] = await Promise.all([
        pipelinesAt(options.pool, access.tenantId),
        userLocale(options.pool, access),
      ]);
      const pipelines = published?.pipelines ?? [];
      return { items: pipelines.map(({ key, name }) => ({ key, name: labelIn(name, locale) })) };
    });
  };
}

function transitionRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.deal.transition' as const };
    const schema = { tags: ['crm'], params: idParams, body: move, response: { 200: deal } };
    app.post('/deals/:id/transitions', { config, schema }, async (request, reply) => {
      const {
        target_stage_id: to,
        expected_version: expectedVersion,
        lost_reason: lostReason,
        note,
      } = request.body;
      const outcome = await moveDeal(options, request, {
        id: request.params.id,
        to,
        expectedVersion,
        lostReason,
        note,
      });
      if (outcome.kind === 'not_found')
        return sendDenied(options.audit, request, reply, {
          status: 404,
          action: 'crm.deal.transition',
        });
      if (outcome.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (outcome.kind === 'refused')
        return sendProblem(request, reply, {
          status: 409,
          code: 'TRANSITION_REJECTED',
          detail: outcome.reason,
        });
      return reply
        .header('etag', `"${outcome.deal.revision}"`)
        .send(toDeal(request.access as Access, outcome.deal));
    });
  };
}

export function dealRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(pipelineListRoute(options));
    await app.register(readRoutes(options));
    await app.register(dealEditRoute(options));
    await app.register(transitionRoute(options));
  };
}
