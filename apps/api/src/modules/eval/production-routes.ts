// Production quality by cohort (T-524, PRD EVL-008; behind `feature.eval.production`):
// `GET /eval/production/cohorts?from&to` groups the judged samples of the period (by answer time)
// by channel, team, model and prompt version: samples, judged items, mean score and passes. Only
// runs of suites in the caller's `eval.run.view` scope count, like every run read.
// `GET /eval/production/drift` (T-525): each cohort's recent mean against its baseline.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { readQualityDrift } from '@lavin/settings';
import { sendProblem } from '../../problem.ts';
import type { EvalOptions } from './options.ts';
import { visibleDrift } from './production-drift.ts';
import { PRODUCTION_FEATURE } from './production-sampling.ts';
import { VIEW_RUN } from './runs.ts';

const DAY_MS = 86_400_000;
const instant = z.iso.datetime({ offset: true });
const MAX_DAYS = 92;

const cohort = z.object({
  purpose: z.string().nullable(),
  channel: z.string(),
  team_id: z.guid().nullable(),
  team_name: z.string().nullable(),
  model_version: z.string(),
  prompt_version_id: z.guid().nullable(),
  prompt_version: z.int().nullable(),
  samples: z.int(),
  judged: z.int(),
  passed: z.int(),
  mean_score: z.number().nullable(),
});

const driftView = z.object({
  threshold: z.number(),
  window_days: z.int(),
  baseline_days: z.int(),
  min_samples: z.int(),
  items: z.array(
    z.object({
      channel: z.string(),
      purpose: z.string().nullable(),
      current_mean: z.number().nullable(),
      current_samples: z.int(),
      baseline_mean: z.number().nullable(),
      baseline_samples: z.int(),
      drop: z.number().nullable(),
      drifting: z.boolean(),
    }),
  ),
});

async function cohorts(db: Queryable, access: Access, period: { from: Date; to: Date }) {
  const scope = scopeFilter(access, VIEW_RUN, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter: 3,
  });
  const { rows } = await db.query<z.input<typeof cohort>>(
    `SELECT ps.purpose, ps.channel, ps.team_id, tm.name AS team_name, ps.model_version,
            ps.prompt_version_id, pv.version AS prompt_version,
            count(*)::int AS samples,
            count(*) FILTER (WHERE ri.status = 'done')::int AS judged,
            count(*) FILTER (WHERE ri.outcome = 'pass')::int AS passed,
            round(avg(ri.score) FILTER (WHERE ri.status = 'done'), 4)::float8 AS mean_score
       FROM eval.production_sample ps
       JOIN eval.run r ON r.id = ps.run_id
       JOIN eval.suite s ON s.id = r.suite_id
       JOIN eval.test_case c ON c.suite_version_id = r.suite_version_id AND c.key = ps.id::text
       JOIN eval.run_item ri ON ri.run_id = r.id AND ri.case_id = c.id
       LEFT JOIN orgs.team tm ON tm.id = ps.team_id
       LEFT JOIN aiml.prompt_version pv ON pv.id = ps.prompt_version_id
      WHERE ps.answered_at >= $1 AND ps.answered_at < $2 AND ${scope.text}
      GROUP BY ps.purpose, ps.channel, ps.team_id, tm.name, ps.model_version,
               ps.prompt_version_id, pv.version
      ORDER BY ps.channel, ps.purpose, ps.team_id, ps.model_version, ps.prompt_version_id`,
    [period.from, period.to, ...scope.values],
  );
  return rows;
}

export function productionRoutes(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW_RUN, feature: PRODUCTION_FEATURE } as const;
    const schema = {
      tags: ['eval'],
      querystring: z.object({ from: instant.optional(), to: instant.optional() }),
      response: { 200: z.object({ items: cohort.array() }) },
    };
    app.get('/eval/production/cohorts', { config, schema }, async (request, reply) => {
      const to = request.query.to ? new Date(request.query.to) : new Date();
      const from = request.query.from
        ? new Date(request.query.from)
        : new Date(to.getTime() - 7 * DAY_MS);
      const days = (to.getTime() - from.getTime()) / DAY_MS;
      if (days <= 0 || days > MAX_DAYS)
        return sendProblem(request, reply, { status: 422, code: 'INVALID_PERIOD' });
      const access = request.access as Access;
      return { items: await cohorts(options.pool, access, { from, to }) };
    });
    const driftSchema = { tags: ['eval'], response: { 200: driftView } };
    app.get('/eval/production/drift', { config, schema: driftSchema }, async (request) => {
      const access = request.access as Access;
      const policy = await readQualityDrift(options.pool, access.tenantId);
      return { ...policy, items: await visibleDrift(options.pool, access, policy) };
    });
  };
}
