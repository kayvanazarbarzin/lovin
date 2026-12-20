// Queue routes (T-520, PRD CTI-007; behind `feature.cti.queues`): supervisors read the queues with
// the PBX's last observed status and the members the gateway applied (`cti.call.view` with a team,
// unit or tenant grant — an agent's own-calls grant is not enough); tenant-wide connection admins
// read them too (T-582) and set the skill a queue needs and an agent's skills.
import { grantsOf, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import { CONFIGURE } from './connections.ts';
import {
  memberSkills,
  listQueues,
  QUEUES_FEATURE,
  replaceSkills,
  saveQueue,
  type QueueRow,
} from './queues.ts';

const VIEW = 'cti.call.view';
const SKILL = z.string().regex(/^[a-z0-9_.-]{1,64}$/u);
const queueView = z.object({
  id: z.guid(),
  connection_id: z.guid(),
  name: z.string(),
  skill: z.string(),
  sync_status: z.enum(['pending', 'synced', 'failed']),
  error: z.string().nullable(),
  members: z.array(z.object({ extension: z.string(), penalty: z.number() })),
  synced_at: z.string().nullable(),
  waiting: z.number().nullable(),
  observed: z
    .array(z.object({ name: z.string(), status: z.string(), paused: z.boolean() }))
    .nullable(),
  observed_at: z.string().nullable(),
  version: z.number(),
});
const skills = z
  .array(z.strictObject({ skill: SKILL, level: z.number().int().min(1).max(5) }))
  .max(20)
  .refine((items) => new Set(items.map((item) => item.skill)).size === items.length, {
    message: 'each skill once',
  });

const toView = (row: QueueRow) => ({
  ...row,
  synced_at: row.synced_at?.toISOString() ?? null,
  observed_at: row.observed_at?.toISOString() ?? null,
});

/** A grant wider than the caller's own calls (team, unit or tenant). */
const supervises = (access: Access) =>
  grantsOf(access, VIEW)?.some((grant) => grant.every((part) => part.scope !== 'own')) ?? false;
const tenantWide = (access: Access) =>
  grantsOf(access, CONFIGURE)?.some((grant) => grant.length === 0) ?? false;

function adminOf(request: FastifyRequest) {
  const access = request.access as Access;
  if (!access.userId || !tenantWide(access)) return null;
  return { access, actorId: access.userId, correlationId: request.id };
}

export function queueRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['cti'];
    // Either of two permissions reads the list (T-582), so the handler checks, not the guard.
    const view = { permission: 'authenticated', feature: QUEUES_FEATURE } as const;
    const list = { tags, response: { 200: z.object({ items: queueView.array() }) } };
    app.get('/cti/queues', { config: view, schema: list }, async (request, reply) => {
      const access = request.access as Access;
      if (!supervises(access) && !tenantWide(access))
        return sendDenied(options.audit, request, reply, { status: 403, action: VIEW });
      const rows = await transaction(options.pool, (tx) => listQueues(tx, access.tenantId));
      return { items: rows.map(toView) };
    });
    const admin = { permission: CONFIGURE, feature: QUEUES_FEATURE } as const;
    const body = z.strictObject({
      connection_id: z.guid(),
      name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
      skill: SKILL,
    });
    const save = { tags, body, response: { 200: queueView } };
    app.put('/cti/queues', { config: admin, schema: save }, async (request, reply) => {
      const actor = adminOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const saved = await transaction(options.pool, (tx) => saveQueue(tx, actor, request.body));
      if (!saved)
        return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
      return toView(saved);
    });
    await app.register(skillRoutes(options));
  };
}

function skillRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: CONFIGURE, feature: QUEUES_FEATURE } as const;
    const params = z.object({ id: z.guid() });
    const response = { 200: z.object({ skills }) };
    const read = { tags: ['cti'], params, response };
    app.get('/cti/agents/:id/skills', { config, schema: read }, async (request, reply) => {
      const actor = adminOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const tenantId = actor.access.tenantId;
      const found = await transaction(options.pool, (tx) =>
        memberSkills(tx, tenantId, request.params.id),
      );
      if (!found)
        return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
      return { skills: found };
    });
    const body = z.strictObject({ skills });
    const write = { tags: ['cti'], params, body, response };
    app.put('/cti/agents/:id/skills', { config, schema: write }, async (request, reply) => {
      const actor = adminOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: CONFIGURE });
      const input = { userId: request.params.id, skills: request.body.skills };
      const saved = await transaction(options.pool, (tx) => replaceSkills(tx, actor, input));
      if (!saved)
        return sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
      return { skills: saved };
    });
  };
}
