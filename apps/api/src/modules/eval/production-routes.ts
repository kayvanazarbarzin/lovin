// Production quality by cohort (T-524, PRD EVL-008; behind `feature.eval.production`):
// `GET /eval/production/cohorts?from&to` groups the judged samples of the period (by answer time)
// by channel, team, model and prompt version: samples, judged items, mean score and passes. Only
// runs of suites in the caller's `eval.run.view` scope count, like every run read.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import type { EvalOptions } from './options.ts';
import { PRODUCTION_FEATURE } from './production-sampling.ts';
import { VIEW_RUN } from './runs.ts';

const DAY_MS = 86_400_000;
const instant = z.iso.datetime({ offset: true });
const MAX_DAYS = 92;

const cohort = z.object({
  purpose: z.string().nullable(),
  channel: z.string(),
  team_id: z.guid().nullable(),
  model_version: z.string(),
  prompt_version_id: z.guid().nullable(),
  samples: z.int(),
  judged: z.int(),
  passed: z.int(),
  mean_score: z.number().nullable(),
});

async function cohorts(db: Queryable, access: Access, period: { from: Date; to: Date }) {
  const scope = scopeFilter(access, VIEW_RUN, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter: 3,
  });
  const { rows } = await db.query<z.input<typeof cohort>>(
    `SELECT ps.purpose, ps.channel, ps.team_id, ps.model_version, ps.prompt_version_id,
            count(*)::int AS samples,
            count(*) FILTER (WHERE ri.status = 'done')::int AS judged,
            count(*) FILTER (WHERE ri.outcome = 'pass')::int AS passed,
            round(avg(ri.score) FILTER (WHERE ri.status = 'done'), 4)::float8 AS mean_score
       FROM eval.production_sample ps
       JOIN eval.run r ON r.id = ps.run_id
       JOIN eval.suite s ON s.id = r.suite_id
       JOIN eval.test_case c ON c.suite_version_id = r.suite_version_id AND c.key = ps.id::text
       JOIN eval.run_item ri ON ri.run_id = r.id AND ri.case_id = c.id
      WHERE ps.answered_at >= $1 AND ps.answered_at < $2 AND ${scope.text}
      GROUP BY ps.purpose, ps.channel, ps.team_id, ps.model_version, ps.prompt_version_id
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
  };
}
