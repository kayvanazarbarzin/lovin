// Leads on Corteza (T-104, PRD §14.2) through CrmRepository: scope is pushed into the Corteza query
// and re-checked per record; out of scope = 404 + audit (AT-01). PATCH needs If-Match (revision);
// a stale one is 412. The Corteza write cannot share Lavin's transaction, so the audit row and
// `lead.created.v1` are written right after it, together.
import { hasPermission, type Access } from '@lavin/authz';
import { CrmConflictError, recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import { createFields, patchFields, toLead } from './lead.ts';
import { idParams, ifMatch, lead, leadCreate, leadPatch, listQuery, page } from './schema.ts';
import type { Lead } from './schema.ts';

export interface CrmOptions {
  pool: Pool;
  audit: AuditStore;
  crm: CrmRepository;
}

const SORTS = {
  created_at: 'createdAt ASC',
  '-created_at': 'createdAt DESC',
  score: 'score ASC',
  '-score': 'score DESC',
} as const;

async function businessUnitOf(pool: Pool, access: Access, teamId: string | null) {
  if (!teamId) return null;
  const { rows } = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE tenant_id = $1 AND id = $2',
    [access.tenantId, teamId],
  );
  return rows[0]?.business_unit_id ?? null;
}

/** Audit row and `lead.created.v1` in one transaction (PII stays out of both). */
async function recordCreation(pool: Pool, request: FastifyRequest, created: Lead) {
  const access = request.access as Access;
  const actor = { type: 'user' as const, id: access.userId ?? '' };
  await transaction(pool, async (tx) => {
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: actor.id,
      action: 'crm.lead.create',
      entity_type: 'lead',
      entity_id: created.id,
      changes: { source: created.source, team_id: created.team_id },
      outcome: 'success',
      correlation_id: request.id,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: access.tenantId,
        event_type: 'lead.created.v1',
        schema_version: 1,
        aggregate_type: 'lead',
        aggregate_id: created.id,
        aggregate_version: created.version,
        correlation_id: request.id,
        actor,
        payload: {
          lead_id: created.id,
          crm_ref: created.crm_ref,
          source: created.source,
          team_id: created.team_id,
          owner_id: created.owner_id,
        },
      }),
    );
  });
}

const notFound = (
  options: CrmOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  action: string,
) => sendDenied(options.audit, request, reply, { status: 404, action });

function readRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const view = { permission: 'crm.lead.view' as const };
    app.get(
      '/leads',
      { config: view, schema: { tags: ['crm'], querystring: listQuery, response: { 200: page } } },
      async (request) => {
        const access = request.access as Access;
        const { cursor, limit, sort, q, status, source, campaign_id, owner_id } = request.query;
        const filters = Object.fromEntries(
          Object.entries({ status, source, campaign_id, owner_user_id: owner_id }).filter(
            ([, value]) => value,
          ),
        ) as Record<string, string>;
        const result = await options.crm.list(access, 'lead', {
          filters,
          limit,
          sort: SORTS[sort],
          ...(q ? { text: q } : {}),
          ...(cursor ? { cursor } : {}),
        });
        return {
          items: result.items.map((record) => toLead(access, record)),
          next_cursor: result.nextCursor,
        };
      },
    );
    app.get(
      '/leads/:id',
      { config: view, schema: { tags: ['crm'], params: idParams, response: { 200: lead } } },
      async (request, reply) => {
        const access = request.access as Access;
        const recordId = recordIdOf(access.tenantId, 'lead', request.params.id);
        const record = recordId ? await options.crm.get(access, 'lead', recordId) : null;
        if (!record) return notFound(options, request, reply, 'crm.lead.view');
        return reply.header('etag', `"${record.revision}"`).send(toLead(access, record));
      },
    );
  };
}

function createRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const create = { permission: 'crm.lead.create' as const };
    app.post(
      '/leads',
      { config: create, schema: { tags: ['crm'], body: leadCreate, response: { 201: lead } } },
      async (request, reply) => {
        const access = request.access as Access;
        const teamId = access.teamIds[0] ?? null;
        const owner = {
          teamId,
          ownerUserId: access.userId ?? '',
          businessUnitId: await businessUnitOf(options.pool, access, teamId),
        };
        const record = await options.crm.create(access, 'lead', createFields(request.body), owner);
        if (!record)
          return sendDenied(options.audit, request, reply, {
            status: 403,
            action: 'crm.lead.create',
          });
        const created = toLead(access, record);
        await recordCreation(options.pool, request, created);
        return reply.code(201).header('etag', `"${record.revision}"`).send(created);
      },
    );
  };
}

/** Field names and the new version only: values may be personal data. */
function auditEdit(
  pool: Pool,
  request: FastifyRequest,
  edit: { fields: string[]; version: number },
) {
  const access = request.access as Access;
  const { id } = request.params as { id: string };
  return writeAudit(pool, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: access.userId ?? '',
    action: 'crm.lead.edit',
    entity_type: 'lead',
    entity_id: id,
    changes: edit,
    outcome: 'success',
    correlation_id: request.id,
  });
}

const staleAsMarker = (error: unknown) => {
  if (error instanceof CrmConflictError) return 'stale' as const;
  throw error;
};

function patchRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.edit' as const };
    const schema = {
      tags: ['crm'],
      params: idParams,
      headers: ifMatch,
      body: leadPatch,
      response: { 200: lead },
    };
    app.patch('/leads/:id', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const { owner_id: ownerId } = request.body;
      if (ownerId && !hasPermission(access, 'crm.lead.assign'))
        return sendDenied(options.audit, request, reply, {
          status: 403,
          action: 'crm.lead.assign',
        });
      const recordId = recordIdOf(access.tenantId, 'lead', request.params.id);
      if (!recordId) return notFound(options, request, reply, 'crm.lead.edit');
      const change = {
        fields: patchFields(request.body),
        revision: Number(request.headers['if-match'].replace(/\D/g, '')),
        ...(ownerId ? { ownerUserId: ownerId } : {}),
      };
      const record = await options.crm
        .update(access, 'lead', recordId, change)
        .catch(staleAsMarker);
      if (record === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (!record) return notFound(options, request, reply, 'crm.lead.edit');
      await auditEdit(options.pool, request, {
        fields: Object.keys(request.body),
        version: record.revision,
      });
      return reply.header('etag', `"${record.revision}"`).send(toLead(access, record));
    });
  };
}

export function crmRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.addContentTypeParser(
      'application/merge-patch+json',
      { parseAs: 'string' },
      app.getDefaultJsonParser('error', 'error'),
    );
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
