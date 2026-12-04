// /inbox/conversations/{id}/identity (T-207): view the link and suggestions, confirm a suggestion,
// unlink. Permission `channels.inbox.assign` in the conversation's scope; out of scope = 404 +
// audit. Confirm/unlink are audited and emit `inbox.conversation.updated.v1` in the same transaction.
import type { Access } from '@lavin/authz';
import { writeOutbox } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import {
  ASSIGN,
  confirmSuggestion,
  identityView,
  scopedConversation,
  unlinkIdentity,
  type ScopedConversation,
} from './identity-store.ts';
import { conversationUpdated, type Change, type ConversationRow } from './routing.ts';

export interface InboxOptions {
  pool: Pool;
  audit: AuditStore;
}

const params = z.object({ id: z.guid() });
const view = z.object({
  linked: z
    .object({
      identity_id: z.guid(),
      contact_id: z.guid(),
      confidence: z.number(),
      verification: z.string(),
    })
    .nullable(),
  suggestions: z.array(
    z.object({ id: z.guid(), contact_id: z.guid(), confidence: z.number(), reason: z.string() }),
  ),
});
const schema = { tags: ['inbox'], params, response: { 200: view } };

type Request = FastifyRequest<{ Params: { id: string } }>;

async function record(
  tx: ClientBase,
  request: Request,
  change: { row: ConversationRow; kind: Change; identityId: string | null },
) {
  const access = request.access as Access;
  await writeAudit(tx, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: access.userId ?? 'unknown',
    action: change.kind === 'identity_linked' ? 'inbox.identity.confirm' : 'inbox.identity.unlink',
    entity_type: 'conversation',
    entity_id: change.row.id,
    outcome: 'success',
    changes: { identity_id: change.identityId, version: change.row.version },
    correlation_id: request.id,
  });
  const actor = { type: 'user' as const, id: access.userId ?? 'unknown' };
  const cause = { tenant_id: access.tenantId, correlation_id: request.id };
  await writeOutbox(tx, conversationUpdated(cause, change.row, { change: change.kind, actor }));
}

type View = Awaited<ReturnType<typeof identityView>>;
type Outcome = { view: View } | { conflict: string };

/** Runs `work` on the locked conversation in scope and sends its view or 409; out of scope → 404
 * (audited). Nothing is written when `work` answers a conflict. */
function withConversation(
  options: InboxOptions,
  work: (tx: ClientBase, conversation: ScopedConversation) => Promise<Outcome>,
) {
  return async (request: Request, reply: FastifyReply) => {
    const access = request.access as Access;
    const result = await transaction(options.pool, async (tx) => {
      const id = request.params.id;
      const conversation = await scopedConversation(tx, { access, id, lock: true });
      return conversation ? work(tx, conversation) : null;
    });
    if (!result) return sendDenied(options.audit, request, reply, { status: 404, action: ASSIGN });
    if ('conflict' in result)
      return sendProblem(request, reply, { status: 409, code: result.conflict });
    return reply.send(result.view);
  };
}

export function identityRoutes(options: InboxOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: ASSIGN } as const;
    const base = '/inbox/conversations/:id/identity';
    app.get(base, { config, schema }, (request, reply) =>
      withConversation(options, async (tx, conversation) => ({
        view: await identityView(tx, conversation),
      }))(request, reply),
    );
    const confirmSchema = { ...schema, body: z.strictObject({ suggestion_id: z.guid() }) };
    app.post(`${base}/confirm`, { config, schema: confirmSchema }, (request, reply) =>
      withConversation(options, async (tx, conversation) => {
        if (conversation.identity_id) return { conflict: 'IDENTITY_LINKED' };
        const actorId = (request.access as Access).userId ?? 'unknown';
        const { suggestion_id: suggestionId } = request.body;
        const linked = await confirmSuggestion(tx, { conversation, suggestionId, actorId });
        if (!linked) return { conflict: 'SUGGESTION_NOT_PENDING' };
        const { row, identityId } = linked;
        await record(tx, request, { row, kind: 'identity_linked', identityId });
        return { view: await identityView(tx, { ...conversation, identity_id: identityId }) };
      })(request, reply),
    );
    app.post(`${base}/unlink`, { config, schema }, (request, reply) =>
      withConversation(options, async (tx, conversation) => {
        const identityId = conversation.identity_id;
        if (!identityId) return { conflict: 'IDENTITY_NOT_LINKED' };
        const row = await unlinkIdentity(tx, conversation);
        await record(tx, request, { row, kind: 'identity_unlinked', identityId });
        return { view: await identityView(tx, { ...conversation, identity_id: null }) };
      })(request, reply),
    );
  };
}
