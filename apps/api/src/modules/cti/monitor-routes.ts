// Monitor routes (T-521, PRD CTI-007; behind `feature.cti.monitor`, `cti.supervise.monitor`):
// the supervisor page's live calls and the listen / whisper / barge request. A call outside the
// supervisor's team or unit is an audited 403; an unknown call an audited 404.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { MONITOR, MONITOR_FEATURE, monitorableCalls, requestMonitor } from './monitor.ts';

const activeCall = z.object({
  id: z.guid(),
  direction: z.string(),
  extension: z.string(),
  agent_user_id: z.guid(),
  agent_name: z.string(),
  started_at: z.string(),
  answered_at: z.string().nullable(),
});

const CONFLICTS = { not_active: 'CALL_NOT_ACTIVE', no_extension: 'NO_EXTENSION' } as const;

export function monitorRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: MONITOR, feature: MONITOR_FEATURE } as const;
    const list = { tags: ['cti'], response: { 200: z.object({ items: activeCall.array() }) } };
    app.get('/cti/calls/active', { config, schema: list }, async (request) => {
      const access = request.access as Access;
      const rows = await transaction(options.pool, (tx) => monitorableCalls(tx, access));
      return {
        items: rows.map(({ connection_id: _connection, ...row }) => ({
          ...row,
          started_at: row.started_at.toISOString(),
          answered_at: row.answered_at?.toISOString() ?? null,
        })),
      };
    });
    const schema = {
      tags: ['cti'],
      params: z.object({ id: z.guid() }),
      body: z.strictObject({ mode: z.enum(['listen', 'whisper', 'barge']) }),
      response: { 202: z.object({ id: z.guid(), status: z.literal('requested') }) },
    };
    app.post('/cti/calls/:id/monitor', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      if (!access.userId)
        return sendDenied(options.audit, request, reply, { status: 403, action: MONITOR });
      const actor = { access, userId: access.userId, correlationId: request.id };
      const input = { callId: request.params.id, mode: request.body.mode };
      const outcome = await transaction(options.pool, (tx) => requestMonitor(tx, actor, input));
      if (outcome.kind === 'requested')
        return reply.code(202).send({ id: outcome.id, status: 'requested' as const });
      if (outcome.kind === 'missing' || outcome.kind === 'other_team') {
        const status = outcome.kind === 'missing' ? 404 : 403;
        return sendDenied(options.audit, request, reply, { status, action: MONITOR });
      }
      return sendProblem(request, reply, { status: 409, code: CONFLICTS[outcome.kind] });
    });
  };
}
