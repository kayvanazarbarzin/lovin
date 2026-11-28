// GET /cases/{id}, POST /cases/{id}/assign, POST /cases/{id}/close (T-120). Out of scope is 404 +
// audit (PRD §14: operator A never sees operator B's case by changing the id); stale is 412.
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { assignCase, closeCase, type Actor, type CaseOutcome } from './case-service.ts';
import { caseView, findCase, toCaseView } from './cases.ts';

const params = z.strictObject({ id: z.guid() });
const assignBody = z.strictObject({ assignee_id: z.guid(), expected_version: z.int().positive() });
const closeBody = z.strictObject({
  expected_version: z.int().positive(),
  resolution: z.string().trim().min(1).max(2000).optional(),
  consent_id: z.guid().optional(),
  recording_id: z.guid().optional(),
});
const tags = ['support'];

interface Options {
  pool: Pool;
  audit: AuditStore;
}
interface Context {
  request: FastifyRequest;
  reply: FastifyReply;
  action: string;
}

const actorOf = (request: FastifyRequest): Actor | null => {
  const access = request.access as Access | undefined;
  return access?.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
};

function send(options: Options, context: Context, outcome: CaseOutcome) {
  const { request, reply, action } = context;
  switch (outcome.kind) {
    case 'done':
      return reply.header('etag', `"${outcome.case.version}"`).send(outcome.case);
    case 'not_found':
      return sendDenied(options.audit, request, reply, { status: 404, action });
    case 'stale':
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    case 'closed':
      return sendProblem(request, reply, { status: 409, code: 'CASE_CLOSED' });
    case 'refused':
      return sendProblem(request, reply, {
        status: 409,
        code: 'CASE_REFUSED',
        detail: outcome.reason,
      });
  }
}

function viewRoute(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'support.case.view' as const };
    const schema = { tags, params, response: { 200: caseView } };
    app.get('/cases/:id', { config, schema }, async (request, reply) => {
      const found = await findCase(options.pool, request.access as Access, {
        id: request.params.id,
        permission: 'support.case.view',
      });
      const outcome: CaseOutcome = found
        ? { kind: 'done', case: toCaseView(found) }
        : { kind: 'not_found' };
      return send(options, { request, reply, action: 'support.case.view' }, outcome);
    });
  };
}

function assignRoute(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    const action = 'support.case.assign';
    const config = { permission: action } as const;
    const schema = { tags, params, body: assignBody, response: { 200: caseView } };
    app.post('/cases/:id/assign', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action });
      const outcome = await assignCase(options.pool, actor, {
        id: request.params.id,
        assigneeId: request.body.assignee_id,
        expectedVersion: request.body.expected_version,
      });
      return send(options, { request, reply, action }, outcome);
    });
  };
}

function closeRoute(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    const action = 'support.case.close';
    const config = { permission: action } as const;
    const schema = { tags, params, body: closeBody, response: { 200: caseView } };
    app.post('/cases/:id/close', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action });
      const outcome = await closeCase(options.pool, actor, {
        id: request.params.id,
        expectedVersion: request.body.expected_version,
        resolution: request.body.resolution,
        consentId: request.body.consent_id,
        recordingId: request.body.recording_id,
      });
      return send(options, { request, reply, action }, outcome);
    });
  };
}

export function caseRoutes(options: Options): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(viewRoute(options));
    await app.register(assignRoute(options));
    await app.register(closeRoute(options));
  };
}
