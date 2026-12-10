// /admin/group-mappings* (T-347): AD group → role template mappings, with a tenant-wide
// `iam.group.map` grant. A mapping to a role with a sensitive permission answers 202 and waits for
// a second holder's approval.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AuditStore } from '../audit/index.ts';
import {
  approveMapping,
  createMapping,
  deleteMapping,
  rejectMapping,
  type MappingOutcome,
} from './group-change.ts';
import { mappingsView } from './group-mappings.ts';
import * as schema from './group-schema.ts';
import { sendRefusal, tenantWide } from './guard.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
interface Options {
  pool: Pool;
  audit: AuditStore;
}

const MAP = 'iam.group.map' as const;
const config = { permission: MAP };
const tags = ['admin'];
const created = { 201: schema.mappingResult, 202: schema.mappingResult };
const decided = { 200: schema.mappingResult };

function respond(
  options: Options,
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: MappingOutcome,
) {
  if (outcome.kind === 'refused')
    return sendRefusal(options.audit, request, reply, { refusal: outcome, permission: MAP });
  const { status, id, requestId } = outcome;
  const code = status === 'pending_approval' ? 202 : status === 'applied' && !requestId ? 201 : 200;
  return reply.code(code).send({ status, id, request_id: requestId });
}

export function groupRoutes(options: Options): FastifyPluginAsyncZod {
  const caller = (request: FastifyRequest, reply: FastifyReply) =>
    tenantWide(options.audit, request, reply, MAP);
  return async (app: App) => {
    const view = { tags, response: { 200: schema.mappingsView } };
    app.get('/admin/group-mappings', { config, schema: view }, async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      return mappingsView(options.pool, who.access.tenantId);
    });
    const create = { tags, body: schema.mappingInput, response: created };
    app.post('/admin/group-mappings', { config, schema: create }, async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      const outcome = await createMapping(options.pool, who, request.body);
      return respond(options, request, reply, outcome);
    });
    const remove = { tags, params: schema.mappingParams, response: { 204: z.null() } };
    app.delete('/admin/group-mappings/:id', { config, schema: remove }, async (request, reply) => {
      const who = await caller(request, reply);
      if (!who) return reply;
      const outcome = await deleteMapping(options.pool, who, request.params.id);
      if (outcome) return respond(options, request, reply, outcome);
      return reply.code(204).send(null);
    });
    const decide = { tags, params: schema.mappingParams, response: decided };
    for (const [verb, action] of [
      ['approve', approveMapping],
      ['reject', rejectMapping],
    ] as const) {
      const url = `/admin/group-mappings/requests/:id/${verb}`;
      app.post(url, { config, schema: decide }, async (request, reply) => {
        const who = await caller(request, reply);
        if (!who) return reply;
        const outcome = await action(options.pool, who, request.params.id);
        return respond(options, request, reply, outcome);
      });
    }
  };
}
