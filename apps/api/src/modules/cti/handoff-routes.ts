// POST /cti/calls/handoff (T-559, ADR-014 §4; `cti.call.transfer`): the voice bot passes a live
// call to a person. Only the bot's own client may (a person holding the permission → audited 403),
// so no one else can redirect calls or put words in the bot's mouth. A call unknown, outside the
// scope or already with an agent is an audited 404; a second request for a call, or a tenant
// without a hand-off target, a 409.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  HANDOFF_REASONS,
  requestHandoff,
  TRANSFER,
  VOICE_BOT_CLIENT,
  type HandoffActor,
} from './handoff.ts';

export const handoffTurn = z.strictObject({
  role: z.enum(['caller', 'bot']),
  text: z.string().trim().min(1).max(2_000),
});

const CONFLICTS = { exists: 'HANDOFF_EXISTS', no_target: 'NO_HANDOFF_TARGET' } as const;

/** The bot's actor, or null for anyone else. */
export function botOf(request: FastifyRequest): HandoffActor | null {
  const principal = request.principal;
  if (principal?.kind !== 'service' || principal.clientId !== VOICE_BOT_CLIENT) return null;
  const access = request.access as Access;
  return { access, type: 'service', id: VOICE_BOT_CLIENT, correlationId: request.id };
}

export function handoffRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['cti'],
      body: z.strictObject({
        channel_id: z.string().regex(/^\d{1,20}\.\d{1,20}$/),
        reason: z.enum(HANDOFF_REASONS),
        turns: handoffTurn.array().max(24),
      }),
      response: {
        202: z.object({ id: z.guid(), call_id: z.guid(), status: z.literal('requested') }),
      },
    };
    const config = { permission: TRANSFER, client: VOICE_BOT_CLIENT } as const;
    app.post('/cti/calls/handoff', { config, schema }, async (request, reply) => {
      const input = {
        channelId: request.body.channel_id,
        reason: request.body.reason,
        turns: request.body.turns,
      };
      const actor = botOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: TRANSFER });
      const outcome = await transaction(options.pool, (tx) => requestHandoff(tx, actor, input));
      if (outcome.kind === 'requested')
        return reply
          .code(202)
          .send({ id: outcome.id, call_id: outcome.callId, status: 'requested' as const });
      if (outcome.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: TRANSFER });
      return sendProblem(request, reply, { status: 409, code: CONFLICTS[outcome.kind] });
    });
  };
}
