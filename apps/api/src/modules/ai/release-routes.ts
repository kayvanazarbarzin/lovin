// /ai/releases (BPM-AI-CHANGE-01, E2E-04, T-407): `POST` proposes a release of a candidate prompt
// version (202; the golden-set run is queued and the worker starts the process), `GET` lists a
// tenant's releases (optionally by key) and `GET /{id}` shows one with its rollout and last
// monitoring check. Decisions are BPM cards (`POST /tasks/{id}/transition`, release-hook.ts).
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { proposeBody, proposeRelease, type EvalRunStarter } from './release-propose.ts';
import { listReleases, viewRelease, type ReleaseRow } from './release-repo.ts';
import { idParams, listQuery } from './schema.ts';

const tags = ['ai'];
const VIEW = 'ai.prompt.view';
const EDIT = 'ai.prompt.edit';

export const releaseView = z.object({
  id: z.uuid(),
  prompt_key: z.string(),
  candidate_id: z.uuid(),
  previous_id: z.uuid().nullable(),
  suite_id: z.uuid(),
  eval_run_id: z.uuid(),
  status: z.string(),
  stages: z.array(z.int()),
  stage: z.int(),
  share: z.int(),
  stage_started_at: z.date().nullable(),
  monitor: z.record(z.string(), z.number()),
  pilot_team_id: z.uuid().nullable(),
  proposed_by: z.uuid(),
  approved_by: z.uuid().nullable(),
  reason: z.string().nullable(),
  last_check: z.record(z.string(), z.unknown()).nullable(),
  version: z.int(),
  created_at: z.date(),
  updated_at: z.date(),
});

const toView = (row: ReleaseRow) => {
  const {
    tenant_id: _tenant,
    process_instance_id: _instance,
    last_job_id: _job,
    monitor,
    ...rest
  } = row;
  return { ...rest, monitor: { ...monitor }, version: Number(row.version) };
};

export interface ReleaseOptions {
  pool: import('pg').Pool;
  audit: AuditStore;
  startEvalRun: EvalRunStarter;
}

type App = Parameters<FastifyPluginAsyncZod>[0];

function proposeRoute(app: App, options: ReleaseOptions) {
  const schema = { tags, body: proposeBody, response: { 202: releaseView } };
  app.post('/ai/releases', { config: { permission: EDIT }, schema }, async (request, reply) => {
    const access = request.access as Access;
    if (!access.userId)
      return sendDenied(options.audit, request, reply, { status: 403, action: EDIT });
    const caller = { access, actorId: access.userId, correlationId: request.id };
    const result = await transaction(options.pool, (tx) =>
      proposeRelease(tx, caller, { body: request.body, startEvalRun: options.startEvalRun }),
    );
    if ('release' in result) return reply.status(202).send(toView(result.release));
    if (result.status === 404)
      return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
    return sendProblem(request, reply, result);
  });
}

function readRoutes(app: App, options: ReleaseOptions) {
  const list = { tags, querystring: listQuery, response: { 200: releaseView.array() } };
  app.get('/ai/releases', { config: { permission: VIEW }, schema: list }, async (request) => {
    const access = request.access as Access;
    const key = request.query.key;
    const rows = await listReleases(options.pool, { access, ...(key ? { key } : {}) });
    return rows.map(toView);
  });
  const one = { tags, params: idParams, response: { 200: releaseView } };
  app.get(
    '/ai/releases/:id',
    { config: { permission: VIEW }, schema: one },
    async (request, reply) => {
      const access = request.access as Access;
      const id = request.params.id;
      const row = await viewRelease(options.pool, { access, id });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return toView(row);
    },
  );
}

export function releaseRoutes(app: App, options: ReleaseOptions) {
  proposeRoute(app, options);
  readRoutes(app, options);
}
