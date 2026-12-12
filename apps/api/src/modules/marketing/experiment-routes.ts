// A/B experiment routes (T-510, MKT-009; behind `feature.marketing.experiments`):
// `GET|POST /campaigns/{id}/experiments`, `GET /experiments/{id}`, `POST /experiments/{id}/start`
// and `/stop`. Reads need `marketing.campaign.view` on the campaign, writes `.edit`; outside the
// scope is "not found". Counts are live; `result` stays null until the experiment has stopped.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { findCampaign } from './campaigns.ts';
import { experimentCreate, experimentView, type ExperimentResult } from './experiment-schemas.ts';
import { armsOf, stopByHand } from './experiment-stop.ts';
import {
  createExperiment,
  FEATURE,
  findExperiment,
  listExperiments,
  startExperiment,
  variantsOf,
  type ExperimentRow,
} from './experiments.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['marketing'];
const params = z.object({ id: z.guid() });
const DAY_MS = 86_400_000;

async function view(options: MarketingOptions, row: ExperimentRow) {
  const [variants, arms] = await Promise.all([
    variantsOf(options.pool, row.id),
    armsOf(options.pool, row.id),
  ]);
  const rate = (key: string) => {
    const arm = arms.find((item) => item.key === key);
    return arm?.exposures ? Math.round((arm.conversions / arm.exposures) * 10_000) / 10_000 : null;
  };
  const started = row.started_at;
  return {
    ...row,
    significance: Number(row.significance),
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    started_at: started?.toISOString() ?? null,
    stopped_at: row.stopped_at?.toISOString() ?? null,
    ends_at: started ? new Date(started.getTime() + row.max_days * DAY_MS).toISOString() : null,
    sample_reached: arms.every((arm) => arm.exposures >= row.min_sample),
    variants: variants.map((variant) => {
      const arm = arms.find((item) => item.key === variant.key);
      return {
        key: variant.key,
        text: variant.text,
        weight: variant.weight,
        baseline: variant.is_baseline,
        exposures: arm?.exposures ?? 0,
        conversions: arm?.conversions ?? 0,
        rate: rate(variant.key),
      };
    }),
    result: row.status === 'stopped' ? (row.result as ExperimentResult) : null,
  };
}

function listRoute(app: App, options: MarketingOptions) {
  const list = { 200: z.object({ items: z.array(experimentView) }) };
  const read = { permission: VIEW, feature: FEATURE } as const;
  app.get(
    '/campaigns/:id/experiments',
    { config: read, schema: { tags, params, response: list } },
    async (request, reply) => {
      const access = request.access as Access;
      const campaign = await findCampaign(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!campaign)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const rows = await listExperiments(options.pool, campaign.id);
      return { items: await Promise.all(rows.map((row) => view(options, row))) };
    },
  );
}

function createRoute(app: App, options: MarketingOptions) {
  const create = { tags, params, body: experimentCreate, response: { 201: experimentView } };
  const write = { permission: EDIT, feature: FEATURE } as const;
  app.post(
    '/campaigns/:id/experiments',
    { config: write, schema: create },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
      const { body } = request;
      const saved = await transaction(options.pool, (tx) =>
        createExperiment(tx, actor, {
          campaignId: request.params.id,
          name: body.name,
          target: body.target,
          subjectId: body.touchpoint_id ?? body.lead_form_id ?? '',
          minSample: body.min_sample,
          maxDays: body.max_days,
          significance: body.significance,
          variants: body.variants,
        }),
      );
      if (saved === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (saved === 'unknown_subject')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_EXPERIMENT_SUBJECT' });
      return reply.code(201).send(await view(options, saved));
    },
  );
}

const STEP_PROBLEMS = {
  not_draft: { status: 409, code: 'EXPERIMENT_NOT_DRAFT' },
  subject_busy: { status: 409, code: 'EXPERIMENT_RUNNING' },
  not_running: { status: 409, code: 'EXPERIMENT_NOT_RUNNING' },
} as const;

function experimentRoutes(app: App, options: MarketingOptions) {
  const one = { tags, params, response: { 200: experimentView } };
  app.get(
    '/experiments/:id',
    { config: { permission: VIEW, feature: FEATURE }, schema: one },
    async (request, reply) => {
      const access = request.access as Access;
      const row = await findExperiment(
        options.pool,
        { access },
        { id: request.params.id, permission: VIEW },
      );
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return view(options, row);
    },
  );
  for (const step of ['start', 'stop'] as const)
    app.post(
      `/experiments/:id/${step}`,
      { config: { permission: EDIT, feature: FEATURE }, schema: one },
      async (request, reply) => {
        const actor = actorOf(request);
        const outcome = await transaction(options.pool, async (tx) => {
          if (!actor) return 'missing' as const;
          const input = { id: request.params.id, permission: EDIT, lock: true };
          const row = await findExperiment(tx, actor, input);
          if (!row) return 'missing' as const;
          return step === 'start' ? startExperiment(tx, actor, row) : stopByHand(tx, actor, row);
        });
        if (outcome === 'missing')
          return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        if (typeof outcome === 'string') return sendProblem(request, reply, STEP_PROBLEMS[outcome]);
        return view(options, outcome);
      },
    );
}

export function experimentAdminRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, options);
    createRoute(app, options);
    experimentRoutes(app, options);
  };
}
