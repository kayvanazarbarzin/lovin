// A customer group's accounts (T-537): GET /customer-groups/{id}/members lists members (or, with
// `state=excluded`, the accounts excluded by hand) inside the caller's `crm.account.view` scope;
// PUT /customer-groups/{id}/members/{accountId} includes, excludes or clears an account by hand
// (`crm.group.manage`). Only an account the caller can see may be changed (else 404 + audit). A
// rule group takes no hand changes; only a mixed group takes excludes.
import type { Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { cursor, groupMembers } from './group-accounts.ts';
import { groupAccount } from './group-schema.ts';
import { liveGroup, lockGroups, setManual, type GroupRow } from './group-store.ts';
import type { CrmOptions } from './options.ts';
import { idParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['crm'];
const MANUAL = ['include', 'exclude'] as const;
type Manual = (typeof MANUAL)[number] | null;

const memberQuery = z.strictObject({
  state: z.enum(['member', 'excluded']).default('member'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(1000).optional(),
});
const memberParams = idParams.extend({ accountId: z.guid() });

/** Whether this kind of group takes this hand change (a clear is always allowed). */
const takes = (group: GroupRow, manual: Manual) =>
  manual === null || group.kind === 'mixed' || (group.kind === 'manual' && manual === 'include');

function list(app: App, options: CrmOptions) {
  app.get(
    '/customer-groups/:id/members',
    {
      config: { permission: 'crm.group.view' },
      schema: {
        tags,
        params: idParams,
        querystring: memberQuery,
        response: {
          200: z.object({ items: z.array(groupAccount), next_cursor: z.string().nullable() }),
        },
      },
    },
    async (request, reply) => {
      const access = request.access as Access;
      const { state, limit } = request.query;
      const after = cursor.decode(request.query.cursor, 2);
      if (request.query.cursor && !after)
        return sendProblem(request, reply, { status: 400, code: 'INVALID_CURSOR' });
      const group = await transaction(options.pool, (tx) =>
        liveGroup(tx, access.tenantId, request.params.id),
      );
      if (!group) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      const excluded = state === 'excluded';
      return groupMembers(options.pool, access, { groupId: group.id, excluded, limit, after });
    },
  );
}

interface HandChange {
  groupId: string;
  accountId: string;
  recordId: string;
  manual: Manual;
  correlationId: string;
}

/** The account's membership after the hand change, or the status that refuses it. */
async function applyManual(tx: ClientBase, access: Access, change: HandChange) {
  await lockGroups(tx, access.tenantId);
  const group = await liveGroup(tx, access.tenantId, change.groupId, true);
  if (!group) return 404 as const;
  if (!takes(group, change.manual)) return 422 as const;
  const actor = {
    type: 'user' as const,
    id: access.userId ?? '',
    correlationId: change.correlationId,
  };
  const joined = await setManual(tx, group, {
    recordId: change.recordId,
    manual: change.manual,
    actor,
  });
  await writeAudit(tx, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: access.userId ?? '',
    action: 'crm.group.member',
    entity_type: 'customer_group',
    entity_id: group.id,
    changes: { account_id: change.accountId, manual: change.manual },
    outcome: 'success',
    correlation_id: change.correlationId,
  });
  return joined;
}

function change(app: App, options: CrmOptions) {
  app.put(
    '/customer-groups/:id/members/:accountId',
    {
      config: { permission: 'crm.group.manage' },
      schema: {
        tags,
        params: memberParams,
        body: z.strictObject({ manual: z.enum(MANUAL).nullable() }),
        response: { 200: z.object({ account_id: z.guid(), member: z.boolean() }) },
      },
    },
    async (request, reply) => {
      const access = request.access as Access;
      const { id, accountId } = request.params;
      const recordId = recordIdOf(access.tenantId, 'account', accountId);
      const account = recordId ? await options.crm.get(access, 'account', recordId) : null;
      if (!recordId || !account)
        return sendDenied(options.audit, request, reply, {
          status: 404,
          action: 'crm.group.member',
        });
      const manual = request.body.manual;
      const member = await transaction(options.pool, (tx) =>
        applyManual(tx, access, {
          groupId: id,
          accountId,
          recordId,
          manual,
          correlationId: request.id,
        }),
      );
      if (member === 404) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      if (member === 422) return sendProblem(request, reply, { status: 422, code: 'GROUP_KIND' });
      return { account_id: accountId, member };
    },
  );
}

export function groupMemberRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    list(app, options);
    change(app, options);
  };
}
