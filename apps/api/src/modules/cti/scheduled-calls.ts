// GET /cti/calls/scheduled and POST /cti/calls/scheduled/{id}/cancel (T-591, behind
// `feature.cti.queues` like the booking route in dial.ts). A scheduled call rings its booker's own
// extension, so each person lists and cancels only the calls they booked: someone else's call is
// 404, as if it did not exist. Cancel works only while the call is `requested`; the cti-gateway
// claims rows with `FOR UPDATE SKIP LOCKED`, so a cancel that loses that race finds `dialing` → 409.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import { QUEUES_FEATURE } from './queues.ts';

const DIAL = 'cti.call.dial';
const RECENT_DAYS = 7;
const LIST_LIMIT = 200;
const COLUMNS = `id, number, status, related_type, related_id,
  to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS due_at`;

const scheduledCall = z.object({
  id: z.guid(),
  number: z.string(),
  status: z.enum(['requested', 'dialing', 'sent', 'failed', 'expired', 'cancelled']),
  due_at: z.string(),
  related_type: z.string().nullable(),
  related_id: z.string().nullable(),
});
type ScheduledCall = z.infer<typeof scheduledCall>;

const listQuery = z
  .object({
    related_type: z.string().min(1).max(64).optional(),
    related_id: z.string().min(1).max(128).optional(),
  })
  .refine((query) => !query.related_type === !query.related_id, {
    message: 'related_type and related_id go together',
  });

/** The caller's calls still waiting, then those due in the last week, soonest first. */
async function listCalls(pool: Pool, access: Access, query: z.infer<typeof listQuery>) {
  const { rows } = await pool.query<ScheduledCall>(
    `SELECT ${COLUMNS} FROM call.dial_request
      WHERE tenant_id = $1 AND requested_by = $2 AND due_at IS NOT NULL
        AND (status = 'requested' OR due_at > now() - make_interval(days => $3))
        AND ($4::text IS NULL OR (related_type = $4 AND related_id = $5))
      ORDER BY due_at LIMIT ${LIST_LIMIT}`,
    [access.tenantId, access.userId, RECENT_DAYS, query.related_type ?? null, query.related_id],
  );
  return rows;
}

type Cancelled = { kind: 'cancelled'; call: ScheduledCall } | { kind: 'not_found' | 'too_late' };

async function cancelCall(
  pool: Pool,
  caller: { access: Access; userId: string; correlationId: string },
  id: string,
): Promise<Cancelled> {
  const { access, userId } = caller;
  return transaction(pool, async (tx): Promise<Cancelled> => {
    const mine = [id, access.tenantId, userId];
    const { rows } = await tx.query<ScheduledCall>(
      `UPDATE call.dial_request SET status = 'cancelled'
        WHERE id = $1 AND tenant_id = $2 AND requested_by = $3 AND due_at IS NOT NULL
          AND status = 'requested'
        RETURNING ${COLUMNS}`,
      mine,
    );
    const call = rows[0];
    if (!call) {
      const found = await tx.query(
        `SELECT 1 FROM call.dial_request
          WHERE id = $1 AND tenant_id = $2 AND requested_by = $3 AND due_at IS NOT NULL`,
        mine,
      );
      return { kind: found.rowCount ? 'too_late' : 'not_found' };
    }
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: userId,
      action: DIAL,
      entity_type: 'cti.dial_request',
      entity_id: call.id,
      outcome: 'success',
      changes: { status: 'cancelled' }, // always from `requested`
      correlation_id: caller.correlationId,
    });
    return { kind: 'cancelled', call };
  });
}

export function scheduledCallRoutes(options: {
  pool: Pool;
  audit: AuditStore;
}): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: DIAL, feature: QUEUES_FEATURE } as const;
    const list = {
      tags: ['cti'],
      querystring: listQuery,
      response: { 200: z.object({ items: z.array(scheduledCall) }) },
    };
    app.get('/cti/calls/scheduled', { config, schema: list }, async (request) => {
      const access = request.access as Access;
      const items = access.userId ? await listCalls(options.pool, access, request.query) : [];
      return { items };
    });
    const cancel = {
      tags: ['cti'],
      params: z.object({ id: z.guid() }),
      response: { 200: scheduledCall },
    };
    app.post(
      '/cti/calls/scheduled/:id/cancel',
      { config, schema: cancel },
      async (request, reply) => {
        const access = request.access as Access;
        const caller = { access, userId: access.userId ?? '', correlationId: request.id };
        const outcome = access.userId
          ? await cancelCall(options.pool, caller, request.params.id)
          : ({ kind: 'not_found' } as const);
        if (outcome.kind === 'cancelled') return outcome.call;
        if (outcome.kind === 'too_late')
          return sendProblem(request, reply, { status: 409, code: 'INVALID_TRANSITION' });
        return sendDenied(options.audit, request, reply, { status: 404, action: DIAL });
      },
    );
  };
}
