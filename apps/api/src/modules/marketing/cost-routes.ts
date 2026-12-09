// Campaign costs (T-329, PRD AT-15): `POST /campaigns/{id}/costs` adds one entry by hand,
// `POST /marketing/costs/import` adds the rows of a CSV file (text/csv, ≤ 1 MiB, ≤ 5000 rows) all
// or nothing — any bad row → 422 INVALID_ROWS with every problem as `/rows/<row>/<column>`,
// nothing saved; `GET /campaigns/{id}/costs` lists a campaign's entries (`analytics.financial.
// view`). A campaign outside the caller's edit scope is "not found" (manual entry) or an
// `unknown_campaign` row problem (CSV).
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { costCreate, costView, toCostView, type CostCreate } from './cost-schemas.ts';
import { importCosts, type CostIssue } from './cost-import.ts';
import {
  auditCosts,
  checkCost,
  insertCosts,
  listCosts,
  FINANCIAL,
  type CostInput,
  type CostRow,
} from './costs.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, type Actor } from './records.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });

const REFUSAL_CODES = {
  unknown_touchpoint: 'UNKNOWN_TOUCHPOINT',
  currency_mismatch: 'CURRENCY_MISMATCH',
} as const;

function costInput(campaignId: string, body: CostCreate): CostInput {
  return {
    campaignId,
    touchpointId: body.touchpoint_id ?? null,
    amount: body.amount,
    currency: body.currency ?? null,
    startsAt: body.period_starts_at,
    endsAt: body.period_ends_at,
    source: body.source,
    note: body.note ?? '',
  };
}

function saveCost(options: MarketingOptions, actor: Actor, cost: CostInput) {
  return transaction(options.pool, async (tx) => {
    const checked = await checkCost(tx, actor.access, { cost, cache: new Map() });
    if ('refusal' in checked) return checked.refusal;
    const entries = [{ cost, campaign: checked.campaign }];
    const rows = await insertCosts(tx, actor, { entries, importId: null });
    await auditCosts(tx, actor, { rows });
    return rows[0] as CostRow;
  });
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: EDIT } as const;
    const schema = { tags, params: idParams, body: costCreate, response: { 201: costView } };
    app.post('/campaigns/:id/costs', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const saved = await saveCost(options, actor, costInput(request.params.id, request.body));
      if (saved === 'unknown_campaign')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (typeof saved === 'string')
        return sendProblem(request, reply, { status: 422, code: REFUSAL_CODES[saved] });
      return reply.code(201).send(toCostView(saved));
    });
  };
}

function listRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: FINANCIAL } as const;
    const response = { 200: z.object({ items: z.array(costView) }) };
    const schema = { tags, params: idParams, response };
    app.get('/campaigns/:id/costs', { config, schema }, async (request, reply) => {
      const rows = await listCosts(options.pool, request.access as Access, request.params.id);
      if (!rows)
        return sendDenied(options.audit, request, reply, { status: 404, action: FINANCIAL });
      return { items: rows.map(toCostView) };
    });
  };
}

const problemErrors = (issues: CostIssue[]) =>
  issues.map((issue) => ({ path: `/rows/${issue.line}/${issue.column}`, message: issue.code }));

function importRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.addContentTypeParser(
      'text/csv',
      { parseAs: 'string', bodyLimit: 1_048_576 },
      (_request, body, done) => done(null, body),
    );
    const config = { permission: EDIT } as const;
    const response = { 201: z.object({ import_id: z.guid(), entries: z.int() }) };
    const schema = { tags, body: z.string(), response };
    app.post('/marketing/costs/import', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
      const outcome = await importCosts(options.pool, actor, request.body);
      if ('issues' in outcome) {
        const errors = problemErrors(outcome.issues);
        return sendProblem(request, reply, { status: 422, code: 'INVALID_ROWS', errors });
      }
      return reply.code(201).send({ import_id: outcome.importId, entries: outcome.entries });
    });
  };
}

export function costRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(listRoute(options));
    await app.register(importRoute(options));
  };
}
