// Broadcast API (T-211): create a draft, read it with its recipient outcomes, approve it. A draft
// sends nothing; only approval by a second user starts the fan-out (fanout.ts). Out of scope = 404
// + audit; the creator approving their own broadcast = 403 SELF_APPROVAL + audit.
import type { Access } from '@lavin/authz';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  APPROVE,
  approve,
  createDraft,
  findBroadcast,
  inApproveScope,
  recipientCounts,
  SEND,
  type Actor,
  type BroadcastRow,
  type SegmentSource,
} from './store.ts';

export interface BroadcastOptions {
  pool: Pool;
  audit: AuditStore;
  /** The marketing module's segment resolver (wired by the server; marketing depends on us). */
  segments: SegmentSource;
}

const createBody = z
  .strictObject({
    account_id: z.uuid(),
    /** CRM (Corteza) contact record ids. */
    contact_ids: z
      .array(z.string().regex(/^\d{1,20}$/))
      .min(1)
      .max(1000)
      .optional(),
    /** A segment version instead: its contacts in the creator's scope, frozen into the draft. */
    segment_version_id: z.uuid().optional(),
    /** Required for an email account, ignored otherwise. */
    subject: z.string().trim().min(1).max(998).optional(),
    text: z.string().trim().min(1).max(4096),
  })
  .refine((body) => (body.contact_ids === undefined) !== (body.segment_version_id === undefined), {
    message: 'give either contact_ids or segment_version_id',
  });

const broadcastView = z.object({
  id: z.uuid(),
  account_id: z.uuid(),
  provider: z.string(),
  status: z.enum(['draft', 'approved']),
  contact_count: z.int(),
  segment_version_id: z.uuid().nullable(),
  version: z.int(),
  /** Recipients so far: `requested`, or the suppression reason → count. */
  recipients: z.record(z.string(), z.int()),
});
const idParams = z.object({ id: z.uuid() });

function actorOf(request: FastifyRequest): Actor | null {
  const access = request.access as Access;
  return access.userId ? { access, userId: access.userId, correlationId: request.id } : null;
}

async function toView(
  tx: Parameters<typeof recipientCounts>[0],
  row: BroadcastRow,
): Promise<z.infer<typeof broadcastView>> {
  const { id, account_id, provider, status, contact_count, segment_version_id, version } = row;
  const recipients = await recipientCounts(tx, id);
  const counts = { contact_count, segment_version_id, version, recipients };
  return { id, account_id, provider, status, ...counts };
}

function createRoute(options: BroadcastOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['channels'], body: createBody, response: { 201: broadcastView } };
    app.post(
      '/channels/broadcasts',
      { config: { permission: SEND }, schema },
      async (request, reply) => {
        const actor = actorOf(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: SEND });
        const { account_id, contact_ids, segment_version_id, subject, text } = request.body;
        const input = {
          accountId: account_id,
          contactIds: contact_ids,
          segmentVersionId: segment_version_id,
          subject,
          text,
        };
        const result = await transaction(options.pool, async (tx) => {
          const created = await createDraft(tx, actor, input, options.segments);
          if ('refused' in created) return created;
          const row = await findBroadcast(tx, { access: actor.access, id: created.id });
          if (!row) throw new Error('created broadcast not readable');
          return { view: await toView(tx, row) };
        });
        if ('refused' in result)
          return sendProblem(request, reply, { status: 422, code: result.refused });
        return reply.code(201).send(result.view);
      },
    );
  };
}

function readRoute(options: BroadcastOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['channels'], params: idParams, response: { 200: broadcastView } };
    const config = { permission: 'authenticated' } as const;
    app.get('/channels/broadcasts/:id', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const view = await transaction(options.pool, async (tx) => {
        const row = await findBroadcast(tx, { access, id: request.params.id });
        return row ? toView(tx, row) : null;
      });
      if (!view) return sendDenied(options.audit, request, reply, { status: 404, action: APPROVE });
      return view;
    });
  };
}

function approveRoute(options: BroadcastOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['channels'], params: idParams, response: { 200: broadcastView } };
    const config = { permission: APPROVE } as const;
    app.post('/channels/broadcasts/:id/approve', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: APPROVE });
      const id = request.params.id;
      const outcome = await transaction(options.pool, async (tx) => {
        const row = await findBroadcast(tx, { access: actor.access, id, lock: true });
        if (!row || !(await inApproveScope(tx, actor.access, id))) return 'not_found' as const;
        if (row.created_by === actor.userId) return 'self' as const;
        if (row.status !== 'draft') return 'not_draft' as const;
        await approve(tx, actor, row);
        const approved = await findBroadcast(tx, { access: actor.access, id });
        if (!approved) throw new Error('approved broadcast not readable');
        return toView(tx, approved);
      });
      if (outcome === 'not_found')
        return sendDenied(options.audit, request, reply, { status: 404, action: APPROVE });
      if (outcome === 'self')
        return sendDenied(options.audit, request, reply, {
          status: 403,
          action: APPROVE,
          code: 'SELF_APPROVAL',
        });
      if (outcome === 'not_draft')
        return sendProblem(request, reply, { status: 409, code: 'BROADCAST_NOT_DRAFT' });
      return outcome;
    });
  };
}

export function broadcastRoutes(options: BroadcastOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(readRoute(options));
    await app.register(approveRoute(options));
  };
}
