// GET /crm/assignees (T-540): who a lead can be handed to — active people in the teams that the
// caller's `crm.lead.assign` grant covers (team, business unit or the whole tenant; an own-only
// grant gives just the caller). With `lead_id` (T-584) only those who, as that lead's owner, would
// have it in their `crm.lead.view` scope; their Access is loaded as a background job's is, from
// their direct bindings and the groups of their last sync or login. Without it the list is not
// filtered: meeting participants use it too. PATCH /leads/{id} checks `owner_id` the same way.
import { loadAccess, scopeFilter, type Access } from '@lavin/authz';
import { inScope, recordIdOf, type CrmRecord } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { CrmOptions } from './options.ts';

type Person = { id: string; name: string; subject: string };

const assigneeList = z.object({ items: z.array(z.object({ id: z.guid(), name: z.string() })) });
const assigneeQuery = z.object({ lead_id: z.guid().optional() });

/** Active people in the teams of the caller's `crm.lead.assign` grant; `only` keeps one person. */
async function assignable(options: CrmOptions, access: Access, only?: string) {
  const scope = scopeFilter(access, 'crm.lead.assign', {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.id',
      assignee: 'person.id',
      owner: 'person.id',
    },
    firstParameter: 2,
  });
  const { rows } = await options.pool.query<Person>(
    `SELECT DISTINCT person.id, person.display_name AS name, person.keycloak_sub AS subject
       FROM orgs.team_member member
       JOIN orgs.team t ON t.id = member.team_id
       JOIN orgs.user_profile person
         ON person.id = member.user_id AND person.tenant_id = t.tenant_id
      WHERE person.status = 'active' AND person.source <> 'service'
        AND ($1::uuid IS NULL OR person.id = $1) AND ${scope.text}
      ORDER BY name, person.id
      LIMIT 500`,
    [only ?? null, ...scope.values],
  );
  return rows;
}

/** Whether `person`, once the lead's owner, would have it in their `crm.lead.view` scope. */
async function mayRead(options: CrmOptions, lead: CrmRecord, person: Person) {
  const access = await loadAccess(options.pool, {
    kind: 'user',
    tenantId: lead.tenantId,
    subject: person.subject,
    groups: [],
  });
  return inScope(access, 'crm.lead.view', { ...lead, ownerUserId: person.id });
}

async function readers(options: CrmOptions, lead: CrmRecord, people: Person[]) {
  const allowed = await Promise.all(people.map((person) => mayRead(options, lead, person)));
  return people.filter((_, index) => allowed[index]);
}

/**
 * True when the caller may not hand this lead to `ownerId` (PATCH /leads/{id}). A lead the caller
 * cannot see is not refused here: the update that follows answers 404 and writes nothing.
 */
export async function assigneeRefused(
  options: CrmOptions,
  access: Access,
  change: { recordId: string; ownerId: string },
) {
  const lead = await options.crm.get(access, 'lead', change.recordId);
  if (!lead) return false;
  const people = await assignable(options, access, change.ownerId);
  return (await readers(options, lead, people)).length === 0;
}

export function assigneeRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.assign' as const };
    const schema = { tags: ['crm'], querystring: assigneeQuery, response: { 200: assigneeList } };
    app.get('/crm/assignees', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const people = await assignable(options, access);
      const leadId = request.query.lead_id;
      if (!leadId) return { items: people.map(({ id, name }) => ({ id, name })) };
      const recordId = recordIdOf(access.tenantId, 'lead', leadId);
      const lead = recordId ? await options.crm.get(access, 'lead', recordId) : null;
      if (!lead)
        return sendDenied(options.audit, request, reply, { status: 404, action: 'crm.lead.view' });
      const allowed = await readers(options, lead, people);
      return { items: allowed.map(({ id, name }) => ({ id, name })) };
    });
  };
}
