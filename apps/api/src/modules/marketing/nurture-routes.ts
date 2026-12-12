// Nurture program routes (T-514, MKT-011; behind `feature.marketing.nurture`):
// `GET|POST /marketing/nurture-programs`, `GET /marketing/nurture-programs/{id}` (with its steps
// and enrolment counts), `POST …/{id}/activate|pause`, `POST …/{id}/enrollments` (contact ids or
// a segment version, only while active). Reads need
// `marketing.campaign.view` in the program's unit, writes `.edit`; outside is "not found". The
// enrolments' own state shows as counts; per-contact progress is in `mktg.nurture_step_log`.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  findProgram,
  NURTURE_FEATURE,
  PROGRAM_COLUMNS,
  programScope,
  type ProgramRow,
} from './nurture.ts';
import {
  createProgram,
  enrollInto,
  programCreate,
  programView,
  publishVersion,
  setStatus,
  toView,
} from './nurture-service.ts';
import { steps } from './nurture-steps.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['marketing'];
const params = z.object({ id: z.guid() });
const read = { permission: VIEW, feature: NURTURE_FEATURE } as const;
const write = { permission: EDIT, feature: NURTURE_FEATURE } as const;

function listRoutes(app: App, options: MarketingOptions) {
  const list = { 200: z.object({ items: z.array(programView) }) };
  app.get(
    '/marketing/nurture-programs',
    { config: read, schema: { tags, response: list } },
    async (request) => {
      const access = request.access as Access;
      const scope = programScope(access, VIEW, 1);
      const { rows } = await options.pool.query<ProgramRow>(
        `SELECT ${PROGRAM_COLUMNS} FROM mktg.nurture_program p WHERE ${scope.text}
        ORDER BY p.created_at DESC, p.id LIMIT 200`,
        scope.values,
      );
      return { items: await Promise.all(rows.map((row) => toView(options.pool, row))) };
    },
  );
  const schema = { tags, body: programCreate, response: { 201: programView } };
  app.post('/marketing/nurture-programs', { config: write, schema }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
    const row = await transaction(options.pool, (tx) => createProgram(tx, actor, request.body));
    if (!row) return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
    return reply.code(201).send(await toView(options.pool, row));
  });
}

const PROBLEMS = {
  not_active: { status: 409, code: 'PROGRAM_NOT_ACTIVE' },
  unknown_segment: { status: 422, code: 'UNKNOWN_SEGMENT_VERSION' },
} as const;

function readRoute(app: App, options: MarketingOptions) {
  const one = { tags, params, response: { 200: programView } };
  app.get(
    '/marketing/nurture-programs/:id',
    { config: read, schema: one },
    async (request, reply) => {
      const row = await findProgram(options.pool, request.access as Access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return toView(options.pool, row);
    },
  );
}

function statusRoutes(app: App, options: MarketingOptions) {
  const one = { tags, params, response: { 200: programView } };
  for (const status of ['active', 'paused'] as const)
    app.post(
      `/marketing/nurture-programs/:id/${status === 'active' ? 'activate' : 'pause'}`,
      { config: write, schema: one },
      async (request, reply) => {
        const actor = actorOf(request);
        const row =
          actor &&
          (await transaction(options.pool, (tx) =>
            setStatus(tx, actor, { id: request.params.id, status }),
          ));
        if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        return toView(options.pool, row);
      },
    );
}

function enrollRoute(app: App, options: MarketingOptions) {
  const body = z
    .object({
      contact_ids: z
        .array(z.string().regex(/^\d{1,19}$/u))
        .max(1000)
        .optional(),
      segment_version_id: z.guid().optional(),
    })
    .refine(
      (value) => (value.contact_ids === undefined) !== (value.segment_version_id === undefined),
      { message: 'contact_ids or segment_version_id', path: ['contact_ids'] },
    );
  const enrollSchema = { tags, params, body, response: { 200: z.object({ enrolled: z.int() }) } };
  app.post(
    '/marketing/nurture-programs/:id/enrollments',
    { config: write, schema: enrollSchema },
    async (request, reply) => {
      const actor = actorOf(request);
      const result =
        actor &&
        (await transaction(options.pool, (tx) =>
          enrollInto(tx, actor, { id: request.params.id, ...request.body }),
        ));
      if (!result) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (typeof result === 'string') return sendProblem(request, reply, PROBLEMS[result]);
      return result;
    },
  );
}

function versionRoute(app: App, options: MarketingOptions) {
  const body = z.object({ steps });
  const schema = { tags, params, body, response: { 200: programView } };
  app.post(
    '/marketing/nurture-programs/:id/versions',
    { config: write, schema },
    async (request, reply) => {
      const actor = actorOf(request);
      const input = { id: request.params.id, steps: request.body.steps };
      const row =
        actor && (await transaction(options.pool, (tx) => publishVersion(tx, actor, input)));
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      return toView(options.pool, row);
    },
  );
}

export function nurtureRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    listRoutes(app, options);
    readRoute(app, options);
    statusRoutes(app, options);
    enrollRoute(app, options);
    versionRoute(app, options);
  };
}
