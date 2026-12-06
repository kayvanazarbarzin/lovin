// One shape for every inbox action (T-209): in one transaction the conversation is locked within the
// scope of the action's permission (absent → 404 + audit), refused when merged into another (409) or
// stale against an `If-Match` version (412); the action's work then runs, and unless it answers a
// problem, the change is audited and `inbox.conversation.updated.v1` is written in the same
// transaction. The response is the conversation after the change (+ the new message id, if any).
import type { Access } from '@lavin/authz';
import { writeOutbox, type EventEnvelope } from '@lavin/events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import {
  findConversation,
  loadConversation,
  toConversation,
  type InboxConversation,
} from './conversations.ts';
import { conversationUpdated, type Change } from './routing.ts';

export interface InboxOptions {
  pool: Pool;
  audit: AuditStore;
}

export type Outcome =
  | {
      change: Change;
      /** Audit `changes` of this action. */
      details: Record<string, unknown>;
      messageId?: string;
      /** Events written next to the conversation update (e.g. the send request). */
      events?: EventEnvelope[];
      /** Other conversations this action changed (merge source): each gets its own event. */
      alsoUpdated?: string[];
    }
  /** Repeated request (same idempotency key): nothing written, current state answered. */
  | { unchanged: true; messageId?: string }
  | { problem: { status: 404 | 409 | 422; code: string } };

export interface Action {
  permission: string;
  /** Audit action, e.g. `inbox.conversation.assign`. */
  action: string;
}

export const conversationSchema = z.object({
  id: z.guid(),
  account_id: z.guid(),
  provider: z.string(),
  contact_id: z.guid().nullable(),
  assignee_id: z.guid().nullable(),
  team_id: z.guid().nullable(),
  handled_by: z.enum(['ai', 'human', 'closed']),
  tags: z.array(z.string()),
  sla_due_at: z.string().nullable(),
  sla_breached_at: z.string().nullable(),
  last_message_at: z.string().nullable(),
  opened_at: z.string().nullable(),
  /** When the AI handed the conversation to a human (T-309); the AI no longer answers in it. */
  ai_stopped_at: z.string().nullable(),
  merged_into_id: z.guid().nullable(),
  version: z.number().int(),
});
export const changeSchema = z.object({
  conversation: conversationSchema,
  message_id: z.guid().nullable(),
});

export const ifMatchHeaders = z.object({ 'if-match': z.string().max(40).optional() });

type Request = FastifyRequest<{ Params: { id: string } }>;
export interface WorkContext {
  access: Access;
  correlationId: string;
}
export type Work = (
  tx: ClientBase,
  conversation: InboxConversation,
  context: WorkContext,
) => Promise<Outcome>;
type Result =
  | { denied: true }
  | { problem: { status: 404 | 409 | 412 | 422; code: string } }
  | { row: InboxConversation; messageId: string | null };

function stale(request: Request, conversation: InboxConversation) {
  const header = request.headers['if-match'];
  if (typeof header !== 'string') return false;
  return Number(header.replace(/\D/g, '')) !== conversation.version;
}

async function record(
  tx: ClientBase,
  request: Request,
  input: { spec: Action; row: InboxConversation; outcome: Extract<Outcome, { change: Change }> },
) {
  const access = request.access as Access;
  const actorId = access.userId ?? 'unknown';
  await writeAudit(tx, {
    tenant_id: access.tenantId,
    actor_type: 'user',
    actor_id: actorId,
    action: input.spec.action,
    entity_type: 'conversation',
    entity_id: input.row.id,
    outcome: 'success',
    changes: { ...input.outcome.details, version: input.row.version },
    correlation_id: request.id,
  });
  const cause = { tenant_id: access.tenantId, correlation_id: request.id };
  const actor = { type: 'user' as const, id: actorId };
  const detail = { change: input.outcome.change, actor, messageId: input.outcome.messageId };
  await writeOutbox(tx, conversationUpdated(cause, input.row, detail));
  for (const id of input.outcome.alsoUpdated ?? []) {
    const other = await loadConversation(tx, id);
    if (other) await writeOutbox(tx, conversationUpdated(cause, other, detail));
  }
  for (const event of input.outcome.events ?? []) await writeOutbox(tx, event);
}

async function run(
  options: InboxOptions,
  request: Request,
  input: { spec: Action; work: Work },
): Promise<Result> {
  const access = request.access as Access;
  return transaction(options.pool, async (tx) => {
    const lookup = { access, permission: input.spec.permission, id: request.params.id, lock: true };
    const conversation = await findConversation(tx, lookup);
    if (!conversation) return { denied: true };
    if (conversation.merged_into_id)
      return { problem: { status: 409, code: 'CONVERSATION_MERGED' } };
    if (stale(request, conversation)) return { problem: { status: 412, code: 'VERSION_MISMATCH' } };
    const outcome = await input.work(tx, conversation, { access, correlationId: request.id });
    if ('problem' in outcome) {
      if (outcome.problem.status === 404) return { denied: true };
      return { problem: outcome.problem };
    }
    // Read back tenant-wide: an assign may have moved it out of the caller's own scope.
    const row = (await loadConversation(tx, conversation.id)) ?? conversation;
    if (!('unchanged' in outcome)) await record(tx, request, { spec: input.spec, row, outcome });
    return { row, messageId: outcome.messageId ?? null };
  });
}

/** Route handler for an inbox action; `status` is the success status (200, or 202 for a reply). */
export function changeConversation(options: InboxOptions, spec: Action, work: Work, status = 200) {
  return async (request: Request, reply: FastifyReply) => {
    const result = await run(options, request, { spec, work });
    if ('denied' in result)
      return sendDenied(options.audit, request, reply, { status: 404, action: spec.permission });
    if ('problem' in result) return sendProblem(request, reply, result.problem);
    return reply
      .code(status)
      .header('etag', `"${result.row.version}"`)
      .send({ conversation: toConversation(result.row), message_id: result.messageId });
  };
}
