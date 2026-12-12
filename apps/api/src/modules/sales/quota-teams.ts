// GET /sales/quota-teams (T-503): the teams a caller may give quotas to (their
// `sales.quota.manage` scope) with each team's active members, for the quota form's owner and
// responsible-team choices.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { FEATURE, MANAGE, type QuotaOptions } from './quota-store.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const person = z.object({ id: z.guid(), name: z.string() });
const team = z.object({ id: z.guid(), name: z.string(), members: z.array(person) });

export function quotaTeamRoutes(app: App, options: QuotaOptions) {
  app.get(
    '/sales/quota-teams',
    {
      config: { permission: MANAGE, feature: FEATURE },
      schema: { tags: ['sales'], response: { 200: z.object({ items: z.array(team) }) } },
    },
    async (request) => {
      const access = request.access as Access;
      const scope = scopeFilter(access, MANAGE, {
        columns: { tenant: 't.tenant_id', team: 't.id', businessUnit: 't.business_unit_id' },
      });
      const { rows } = await options.pool.query<z.infer<typeof team>>(
        `SELECT t.id, t.name, coalesce((
                  SELECT jsonb_agg(jsonb_build_object('id', u.id, 'name', u.display_name)
                                   ORDER BY u.display_name, u.id)
                    FROM orgs.team_member m JOIN orgs.user_profile u ON u.id = m.user_id
                   WHERE m.team_id = t.id AND u.status = 'active'), '[]') AS members
           FROM orgs.team t WHERE ${scope.text} ORDER BY t.name, t.id LIMIT 200`,
        scope.values,
      );
      return { items: rows };
    },
  );
}
