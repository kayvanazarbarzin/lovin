// Ad accounts, ad sets and their daily figures (T-505, MKT-008, behind `feature.marketing.ads`):
// `GET /marketing/ad-accounts` (with their ad sets, `marketing.analytics.view`),
// `POST /marketing/ad-accounts`, `POST /marketing/ad-sets`, `PUT /marketing/ad-sets/{id}/figures/
// {day}` (typed in: label `manual`, or `estimated`) and `POST /marketing/ad-accounts/{id}/import`
// (the platform's daily report as text/csv ≤ 1 MiB / 5000 rows, all or nothing: any bad row →
// 422 INVALID_ROWS `/rows/<row>/<column>`; label `import`, or `estimated` per row). Writes need
// `marketing.campaign.edit`; things outside the caller's edit scope are "not found".
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AdIssue } from './ad-csv.ts';
import { importFigures, saveFigures, writerOf } from './ad-metrics.ts';
import {
  adAccountCreate,
  adAccountListView,
  adAccountView,
  adSetCreate,
  adSetView,
  figureParams,
  figurePut,
  isoCreated,
} from './ad-schemas.ts';
import {
  ANALYTICS,
  audit,
  createAdAccount,
  createAdSet,
  editableAccount,
  editableAdSet,
  FEATURE,
  listAdAccounts,
} from './ads.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT } from './records.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['marketing'];
const edit = { permission: EDIT, feature: FEATURE } as const;
const idParams = z.object({ id: z.guid() });

const SET_PROBLEMS = {
  unknown_touchpoint: { status: 422, code: 'UNKNOWN_TOUCHPOINT' },
  currency_mismatch: { status: 422, code: 'CURRENCY_MISMATCH' },
  exists: { status: 409, code: 'AD_SET_EXISTS' },
} as const;

function accountRoutes(app: App, options: MarketingOptions) {
  const list = { 200: z.object({ items: z.array(adAccountListView) }) };
  const config = { permission: ANALYTICS, feature: FEATURE } as const;
  app.get(
    '/marketing/ad-accounts',
    { config, schema: { tags, response: list } },
    async (request) => {
      const items = await listAdAccounts(options.pool, request.access as Access);
      return {
        items: items.map((item) => ({
          ...isoCreated(item),
          ad_sets: item.ad_sets.map(isoCreated),
        })),
      };
    },
  );
  const schema = { tags, body: adAccountCreate, response: { 201: adAccountView } };
  app.post('/marketing/ad-accounts', { config: edit, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
    const body = request.body;
    const saved = await transaction(options.pool, (tx) =>
      createAdAccount(tx, actor, {
        businessUnitId: body.business_unit_id,
        platform: body.platform,
        externalId: body.external_id,
        name: body.name,
        currency: body.currency,
        utmSource: body.utm_source ?? body.platform,
      }),
    );
    if (saved === 'denied')
      return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
    if (saved === 'exists')
      return sendProblem(request, reply, { status: 409, code: 'AD_ACCOUNT_EXISTS' });
    return reply.code(201).send(isoCreated(saved));
  });
}

function adSetRoute(app: App, options: MarketingOptions) {
  const schema = { tags, body: adSetCreate, response: { 201: adSetView } };
  app.post('/marketing/ad-sets', { config: edit, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
    const body = request.body;
    const saved = await transaction(options.pool, (tx) =>
      createAdSet(tx, actor, {
        adAccountId: body.ad_account_id,
        campaignId: body.campaign_id,
        touchpointId: body.touchpoint_id ?? null,
        externalId: body.external_id,
        name: body.name,
      }),
    );
    if (saved === 'unknown_account' || saved === 'unknown_campaign')
      return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
    if (typeof saved === 'string') return sendProblem(request, reply, SET_PROBLEMS[saved]);
    return reply.code(201).send(isoCreated(saved));
  });
}

function figureRoute(app: App, options: MarketingOptions) {
  const response = { 200: z.object({ changed: z.boolean() }) };
  const schema = { tags, params: figureParams, body: figurePut, response };
  app.put(
    '/marketing/ad-sets/:id/figures/:day',
    { config: edit, schema },
    async (request, reply) => {
      const actor = actorOf(request);
      const set = actor && (await editableAdSet(options.pool, actor.access, request.params.id));
      if (!actor || !set)
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const { body, params } = request;
      const label = body.estimated ? ('estimated' as const) : ('manual' as const);
      const figure = { ...body, adSetId: set.id, day: params.day, label };
      const changed = await transaction(options.pool, async (tx) => {
        const count = await saveFigures(tx, writerOf(actor), { figures: [figure], importId: null });
        const changes = { day: params.day, spend: body.spend, label, source: body.source };
        if (count)
          await audit(tx, actor, { action: 'marketing.ad_metric.set', id: set.id, changes });
        return count > 0;
      });
      return { changed };
    },
  );
}

const problemErrors = (issues: AdIssue[]) =>
  issues.map((issue) => ({ path: `/rows/${issue.line}/${issue.column}`, message: issue.code }));

function importRoute(app: App, options: MarketingOptions) {
  app.addContentTypeParser(
    'text/csv',
    { parseAs: 'string', bodyLimit: 1_048_576 },
    (_request, body, done) => done(null, body),
  );
  const response = { 201: z.object({ import_id: z.guid(), rows: z.int(), changed: z.int() }) };
  const schema = { tags, params: idParams, body: z.string(), response };
  app.post(
    '/marketing/ad-accounts/:id/import',
    { config: edit, schema },
    async (request, reply) => {
      const actor = actorOf(request);
      const account =
        actor && (await editableAccount(options.pool, actor.access, request.params.id));
      if (!actor || !account)
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const outcome = await importFigures(options.pool, actor, { account, text: request.body });
      if ('issues' in outcome) {
        const errors = problemErrors(outcome.issues);
        return sendProblem(request, reply, { status: 422, code: 'INVALID_ROWS', errors });
      }
      const { importId, rows, changed } = outcome;
      return reply.code(201).send({ import_id: importId, rows, changed });
    },
  );
}

export function adRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    accountRoutes(app, options);
    adSetRoute(app, options);
    figureRoute(app, options);
    importRoute(app, options);
  };
}
