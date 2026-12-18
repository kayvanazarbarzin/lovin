// POST /cti/calls/bot/case-status | case | callback (T-560, ADR-014 §5; owner 2026-12-18): the voice
// bot's data tools on the live call it talks on (bot-tools.ts). Only the bot's own client may (a
// person holding the permission → audited 403), and only while it also holds `crm.contact.view`,
// since each tool matches the caller to a contact. A call unknown, ended, with an agent or outside
// the scope → audited 404; a caller who matches no contact → 409 NO_CONTACT (the bot hands off); a
// tenant without the missed-call board → 409 NO_CALLBACK_BOARD.
import { hasPermission } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  botCallback,
  botCaseStatus,
  botCreateCase,
  CASE_CREATE,
  CASE_VIEW,
  CONTACT_VIEW,
  SUBJECT_MAX,
  TASK_CREATE,
} from './bot-tools.ts';
import { VOICE_BOT_CLIENT, type HandoffActor } from './handoff.ts';
import { botOf, handoffTurn } from './handoff-routes.ts';

type Options = { pool: Pool; audit: AuditStore };
const channel = z.string().regex(/^\d{1,20}\.\d{1,20}$/);
const CONFLICTS = { no_contact: 'NO_CONTACT', no_board: 'NO_CALLBACK_BOARD' } as const;
type Refusal = { kind: 'missing' | keyof typeof CONFLICTS };
type Reply = { request: FastifyRequest; reply: FastifyReply; action: string };

/** The bot's actor when it may use a tool at all; anyone else is refused. */
function toolActor(request: FastifyRequest): HandoffActor | undefined {
  const actor = botOf(request);
  return actor && hasPermission(actor.access, CONTACT_VIEW) ? actor : undefined;
}

const denied = (options: Options, { request, reply, action }: Reply) =>
  sendDenied(options.audit, request, reply, { status: 403, action });

function refused(options: Options, { request, reply, action }: Reply, outcome: Refusal) {
  if (outcome.kind === 'missing')
    return sendDenied(options.audit, request, reply, { status: 404, action });
  return sendProblem(request, reply, { status: 409, code: CONFLICTS[outcome.kind] });
}

function caseStatusRoute(options: Options): FastifyPluginAsyncZod {
  const schema = {
    tags: ['cti'],
    body: z.strictObject({ channel_id: channel }),
    response: {
      200: z.object({
        cases: z.object({ number: z.number().int(), status: z.string() }).array(),
      }),
    },
  };
  return async (app) => {
    const config = { permission: CASE_VIEW, client: VOICE_BOT_CLIENT } as const;
    app.post('/cti/calls/bot/case-status', { config, schema }, async (request, reply) => {
      const answer = { request, reply, action: CASE_VIEW };
      const actor = toolActor(request);
      if (!actor) return denied(options, answer);
      const channelId = request.body.channel_id;
      const outcome = await transaction(options.pool, (tx) => botCaseStatus(tx, actor, channelId));
      if (outcome.kind !== 'listed') return refused(options, answer, outcome);
      return { cases: outcome.cases };
    });
  };
}

function caseRoute(options: Options): FastifyPluginAsyncZod {
  const schema = {
    tags: ['cti'],
    body: z.strictObject({
      channel_id: channel,
      subject: z.string().trim().min(1).max(SUBJECT_MAX),
    }),
    response: { 201: z.object({ id: z.guid(), number: z.number().int() }) },
  };
  return async (app) => {
    const config = { permission: CASE_CREATE, client: VOICE_BOT_CLIENT } as const;
    app.post('/cti/calls/bot/case', { config, schema }, async (request, reply) => {
      const answer = { request, reply, action: CASE_CREATE };
      const actor = toolActor(request);
      if (!actor) return denied(options, answer);
      const input = { channelId: request.body.channel_id, subject: request.body.subject };
      const outcome = await transaction(options.pool, (tx) => botCreateCase(tx, actor, input));
      if (outcome.kind !== 'opened') return refused(options, answer, outcome);
      return reply.code(201).send({ id: outcome.id, number: outcome.number });
    });
  };
}

function callbackRoute(options: Options): FastifyPluginAsyncZod {
  const schema = {
    tags: ['cti'],
    body: z.strictObject({ channel_id: channel, turns: handoffTurn.array().max(24) }),
    response: { 201: z.object({ id: z.guid() }) },
  };
  return async (app) => {
    const config = { permission: TASK_CREATE, client: VOICE_BOT_CLIENT } as const;
    app.post('/cti/calls/bot/callback', { config, schema }, async (request, reply) => {
      const answer = { request, reply, action: TASK_CREATE };
      const actor = toolActor(request);
      if (!actor) return denied(options, answer);
      const input = { channelId: request.body.channel_id, turns: request.body.turns };
      const outcome = await transaction(options.pool, (tx) => botCallback(tx, actor, input));
      if (outcome.kind !== 'opened') return refused(options, answer, outcome);
      return reply.code(201).send({ id: outcome.id });
    });
  };
}

export function botToolRoutes(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(caseStatusRoute(options));
    await app.register(caseRoute(options));
    await app.register(callbackRoute(options));
  };
}
