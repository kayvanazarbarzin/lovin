// Leads on Corteza (T-104, PRD §14.2) through CrmRepository: scope is pushed into the Corteza query
// and re-checked per record; out of scope = 404 + audit (AT-01). PATCH needs If-Match (revision);
// a stale one is 412. The Corteza write cannot share Lavin's transaction, so the audit row and
// `lead.created.v1` are written right after it, together.
import { hasPermission, type Access } from '@lavin/authz';
import { CrmConflictError, recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { duplicateCandidates } from './duplicates.ts';
import { createLead } from './intake.ts';
import { dealRoutes } from './deal-routes.ts';
import { groupMemberRoutes } from './group-member-routes.ts';
import { groupRoutes } from './group-routes.ts';
import { mergeRoutes } from './merge-routes.ts';
import { accountProblemRoutes } from './account-problems.ts';
import { accountChoiceRoutes } from './accounts.ts';
import { assigneeRefused, assigneeRoute } from './assignees.ts';
import { withAccountNames } from './lead-accounts.ts';
import { leadMergeHistoryRoute } from './lead-merges.ts';
import { recordRoutes } from './record-routes.ts';
import { reportRoutes } from './report-routes.ts';
import { scoreReasons } from './score-reasons.ts';
import { timelineRoutes } from './timeline-routes.ts';
import { accountVisible } from './assignment.ts';
import type { CrmOptions } from './options.ts';
import { ownerName } from './owner-name.ts';
import { patchFields, toLead } from './lead.ts';
import {
  idParams,
  ifMatch,
  intakeHeaders,
  lead,
  leadCreate,
  leadPatch,
  listQuery,
  page,
  type LeadPatch,
} from './schema.ts';

const SORTS = {
  created_at: 'createdAt ASC',
  '-created_at': 'createdAt DESC',
  score: 'score ASC',
  '-score': 'score DESC',
} as const;

const notFound = (
  options: CrmOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  action: string,
) => sendDenied(options.audit, request, reply, { status: 404, action });

/** Leads share the contact field policies (`toLead`); a hidden or masked `account_id` must not be
 * found out through the list filter (T-596). */
const hidesAccount = (access: Access) =>
  Object.hasOwn(access.redactions['crm.contact'] ?? {}, 'account_id');

function listRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const view = { permission: 'crm.lead.view' as const };
    app.get(
      '/leads',
      { config: view, schema: { tags: ['crm'], querystring: listQuery, response: { 200: page } } },
      async (request, reply) => {
        const access = request.access as Access;
        const { cursor, limit, sort, q, status, source, campaign_id, owner_id, account_id } =
          request.query;
        if (account_id && hidesAccount(access))
          return sendDenied(options.audit, request, reply, {
            status: 403,
            action: 'crm.lead.view',
          });
        const exact = { status, source, campaign_id, owner_user_id: owner_id, account_id };
        const filters = Object.fromEntries(
          Object.entries(exact).filter(([, value]) => value),
        ) as Record<string, string>;
        const result = await options.crm.list(access, 'lead', {
          filters,
          limit,
          sort: SORTS[sort],
          ...(q ? { text: q } : {}),
          ...(cursor ? { cursor } : {}),
        });
        const leads = result.items.map((record) => toLead(access, record));
        return {
          items: await withAccountNames(options.pool, access, leads),
          next_cursor: result.nextCursor,
        };
      },
    );
  };
}

function readOneRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const view = { permission: 'crm.lead.view' as const };
    app.get(
      '/leads/:id',
      { config: view, schema: { tags: ['crm'], params: idParams, response: { 200: lead } } },
      async (request, reply) => {
        const access = request.access as Access;
        const recordId = recordIdOf(access.tenantId, 'lead', request.params.id);
        const record = recordId ? await options.crm.get(access, 'lead', recordId) : null;
        if (!record) return notFound(options, request, reply, 'crm.lead.view');
        const found = toLead(access, record);
        found.duplicate_candidates = await duplicateCandidates(options.crm, access, record);
        found.owner_name = await ownerName(options.pool, access.tenantId, found.owner_id);
        Object.assign(found, await scoreReasons(options.pool, access.tenantId, found));
        return reply.header('etag', `"${record.revision}"`).send(found);
      },
    );
  };
}

function createRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.create' as const };
    const schema = {
      tags: ['crm'],
      headers: intakeHeaders,
      body: leadCreate,
      response: { 201: lead },
    };
    app.post('/leads', { config, schema }, (request, reply) =>
      createLead(options, {
        request,
        reply,
        input: request.body,
        key: request.headers['idempotency-key'],
      }),
    );
  };
}

/** Only the score override and its justification are recorded alongside field names and version. */
function auditEdit(
  pool: Pool,
  request: FastifyRequest,
  { input, version }: { input: LeadPatch; version: number },
) {
  const access = request.access as Access;
  const { id } = request.params as { id: string };
  const { score_override, score_override_reason } = input;
  const override = score_override === undefined ? {} : { score_override, score_override_reason };
  // Service principals (e.g. the BPM worker, T-118) are audited under their client id.
  const service = request.principal?.kind === 'service';
  return writeAudit(pool, {
    tenant_id: access.tenantId,
    actor_type: service ? 'service' : 'user',
    actor_id: (service ? request.principal?.clientId : access.userId) ?? '',
    action: 'crm.lead.edit',
    entity_type: 'lead',
    entity_id: id,
    changes: {
      fields: Object.keys(input).filter((field) => field !== 'score_override_reason'),
      version,
      ...override,
    },
    outcome: 'success',
    correlation_id: request.id,
  });
}

const staleAsMarker = (error: unknown) => {
  if (error instanceof CrmConflictError) return 'stale' as const;
  throw error;
};

const patchSchema = {
  tags: ['crm'],
  params: idParams,
  headers: ifMatch,
  body: leadPatch,
  response: { 200: lead },
};

function patchRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.edit' as const };
    app.patch('/leads/:id', { config, schema: patchSchema }, async (request, reply) => {
      const access = request.access as Access;
      const { owner_id: ownerId } = request.body;
      if (ownerId && !hasPermission(access, 'crm.lead.assign'))
        return sendDenied(options.audit, request, reply, {
          status: 403,
          action: 'crm.lead.assign',
        });
      const recordId = recordIdOf(access.tenantId, 'lead', request.params.id);
      if (!recordId) return notFound(options, request, reply, 'crm.lead.edit');
      if (ownerId && (await assigneeRefused(options, access, { recordId, ownerId })))
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_ASSIGNEE' });
      const { account_id: accountId } = request.body;
      if (accountId && !(await accountVisible(options.crm, access, accountId)))
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_ACCOUNT' });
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
        input: request.body,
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
    await app.register(listRoute(options));
    await app.register(readOneRoute(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
    await app.register(mergeRoutes(options));
    await app.register(leadMergeHistoryRoute(options));
    await app.register(assigneeRoute(options));
    await app.register(dealRoutes(options));
    await app.register(recordRoutes(options));
    await app.register(accountChoiceRoutes(options));
    await app.register(accountProblemRoutes(options));
    await app.register(timelineRoutes(options));
    await app.register(reportRoutes(options));
    await app.register(groupRoutes(options));
    await app.register(groupMemberRoutes(options));
  };
}
