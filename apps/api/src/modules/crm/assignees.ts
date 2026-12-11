// GET /crm/assignees (T-540): who a lead can be handed to — active people in the teams that the
// caller's `crm.lead.assign` grant covers (team, business unit or the whole tenant; an own-only
// grant gives just the caller). Whether each person may read leads is not checked here: group
// grants live in Keycloak tokens, so the list is the caller's teams, not a permission query.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { CrmOptions } from './options.ts';

const assigneeList = z.object({ items: z.array(z.object({ id: z.guid(), name: z.string() })) });

export function assigneeRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.assign' as const };
    const schema = { tags: ['crm'], response: { 200: assigneeList } };
    app.get('/crm/assignees', { config, schema }, async (request) => {
      const access = request.access as Access;
      const scope = scopeFilter(access, 'crm.lead.assign', {
        columns: {
          tenant: 't.tenant_id',
          businessUnit: 't.business_unit_id',
          team: 't.id',
          assignee: 'person.id',
          owner: 'person.id',
        },
      });
      const { rows } = await options.pool.query<{ id: string; name: string }>(
        `SELECT DISTINCT person.id, person.display_name AS name
           FROM orgs.team_member member
           JOIN orgs.team t ON t.id = member.team_id
           JOIN orgs.user_profile person
             ON person.id = member.user_id AND person.tenant_id = t.tenant_id
          WHERE person.status = 'active' AND person.source <> 'service' AND ${scope.text}
          ORDER BY name, person.id
          LIMIT 500`,
        scope.values,
      );
      return { items: rows };
    });
  };
}
