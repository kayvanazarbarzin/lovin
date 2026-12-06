// Writes of the AI first responder (T-309, PRD AI-008), in the caller's transaction. An AI reply is
// one outbound message per inbound message: its `client_msg_id` is derived from the inbound id, so a
// redelivered or replayed event writes nothing twice. A handoff gives the conversation to a human for
// good (`ai_stopped_at`): handled by a human, queued to the handoff team, a new first-response SLA, an
// internal note with the reason and summary (the transcript is the thread itself), one notice to the
// customer, an audit entry and `inbox.conversation.updated.v1` (change `takeover`).
import { createHash } from 'node:crypto';
import { writeOutbox } from '@lavin/events';
import { t, type MessageKey } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { loadConversation, type InboxConversation } from './conversations.ts';
import { queueOutbound } from './reply.ts';
import { conversationUpdated, firstResponseDue, lockConversation } from './routing.ts';

export type HandoffReason =
  'customer_request' | 'opt_out' | 'model' | 'not_answered' | 'ai_unavailable';
const ACTOR = { type: 'service' as const, id: 'ai-responder' };

/** A stable UUID for `purpose` of `messageId` (idempotency key of the AI's own sends). */
function derivedId(purpose: string, messageId: string) {
  const hex = createHash('sha256').update(`${purpose}:${messageId}`).digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** The conversation (merge target followed), locked, when the AI may still answer in it. */
export async function aiConversation(tx: ClientBase, input: { tenantId: string; id: string }) {
  const row = await lockConversation(tx, input.tenantId, input.id);
  if (!row || row.handled_by !== 'ai' || row.ai_stopped_at || row.assignee_id) return undefined;
  return loadConversation(tx, row.id);
}

/** Text of an inbound message of this conversation (or one merged into it). */
export async function inboundText(tx: ClientBase, input: { conversationId: string; id: string }) {
  const { rows } = await tx.query<{ body: string | null }>(
    `SELECT m.body FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
      WHERE m.id = $1 AND m.direction = 'in' AND (c.id = $2 OR c.merged_into_id = $2)`,
    [input.id, input.conversationId],
  );
  return rows[0]?.body ?? undefined;
}

async function changed(
  tx: ClientBase,
  input: { id: string; correlationId: string; messageId?: string },
) {
  const row = await loadConversation(tx, input.id);
  if (!row) return;
  const cause = { tenant_id: row.tenant_id, correlation_id: input.correlationId };
  const change = input.messageId ? 'replied' : 'takeover';
  await writeOutbox(
    tx,
    conversationUpdated(cause, row, { change, actor: ACTOR, messageId: input.messageId }),
  );
}

/** Sends the AI's answer to `inboundId`; false when it was already sent (or cannot be). */
export async function writeAiReply(
  tx: ClientBase,
  input: {
    conversation: InboxConversation;
    inboundId: string;
    text: string;
    traceId: string;
    correlationId: string;
  },
) {
  const queued = await queueOutbound(tx, {
    conversation: input.conversation,
    text: input.text,
    clientMsgId: derivedId('ai-reply', input.inboundId),
    author: { type: 'ai', id: null },
    traceId: input.traceId,
    correlationId: input.correlationId,
  });
  if ('problem' in queued) return false;
  await tx.query(
    `UPDATE chnl.conversation SET sla_due_at = NULL, sla_breached_at = NULL,
            last_message_at = now(), version = version + 1
      WHERE id = $1`,
    [input.conversation.id],
  );
  await writeOutbox(tx, queued.event);
  await changed(tx, {
    id: input.conversation.id,
    correlationId: input.correlationId,
    messageId: queued.messageId,
  });
  return true;
}

export interface Handoff {
  conversation: InboxConversation;
  inboundId: string;
  reason: HandoffReason;
  teamId: string | null;
  summary: string | null;
  correlationId: string;
}

async function stopAi(tx: ClientBase, input: Handoff) {
  const { conversation } = input;
  const due = await firstResponseDue(tx, conversation.tenant_id, new Date());
  await tx.query(
    `UPDATE chnl.conversation
        SET handled_by = 'human', team_id = coalesce($2, team_id), ai_stopped_at = now(),
            sla_due_at = $3, sla_breached_at = NULL, version = version + 1
      WHERE id = $1`,
    [conversation.id, input.teamId, due],
  );
  const reason = t(`inbox.handoff.reason.${input.reason}` as MessageKey);
  const summary = input.summary ?? t('inbox.handoff.noSummary');
  await tx.query(
    `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, author_type, body)
     VALUES ($1, $2, $3, 'note', 'ai', $4)`,
    [
      conversation.tenant_id,
      conversation.id,
      conversation.account_id,
      t('inbox.handoff.note', { reason, summary }),
    ],
  );
}

/** Hands the conversation to a human; the customer is told once. */
export async function handOff(tx: ClientBase, input: Handoff) {
  const { conversation } = input;
  await stopAi(tx, input);
  const notice = await queueOutbound(tx, {
    conversation,
    text: t('inbox.handoff.customer'),
    clientMsgId: derivedId('ai-handoff', input.inboundId),
    author: { type: 'system', id: null },
    correlationId: input.correlationId,
  });
  if (!('problem' in notice)) await writeOutbox(tx, notice.event);
  await writeAudit(tx, {
    tenant_id: conversation.tenant_id,
    actor_type: 'service',
    actor_id: ACTOR.id,
    action: 'inbox.conversation.handoff',
    entity_type: 'conversation',
    entity_id: conversation.id,
    outcome: 'success',
    changes: { reason: input.reason, team_id: input.teamId, message_id: input.inboundId },
    correlation_id: input.correlationId,
  });
  await changed(tx, { id: conversation.id, correlationId: input.correlationId });
}
