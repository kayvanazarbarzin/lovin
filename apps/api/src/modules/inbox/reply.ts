// Agent reply (T-209, ADR-005 §Channel 4): in one transaction the outbound `chnl.message` (author =
// agent, `client_msg_id` from the caller) and `message.send.requested.v1` are written, the pending
// first-response SLA ends, and an AI-handled conversation becomes human-handled. The channel gateway
// sends the pre-written row exactly once (claim.ts); a repeated request with the same
// `client_msg_id` writes nothing and answers the same message.
import { createEvent, type EventEnvelope } from '@lavin/events';
import { t } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import type { Outcome, WorkContext } from './change.ts';
import type { InboxConversation } from './conversations.ts';
import { lastSubject } from './thread.ts';

export const replyBody = z.strictObject({
  text: z.string().trim().min(1).max(4096),
  client_msg_id: z.guid(),
});
type Reply = z.infer<typeof replyBody>;

// `plugin` (T-548): the plugin's own recipient id, sent through its adapter by the gateway.
// `kavenegar` and `sms_http` (T-531): the customer's number, sent as an SMS from the account's line;
// a short code or a named sender cannot receive one.
const SMS_PROVIDERS = new Set(['kavenegar', 'sms_http']);
const CHAT_PROVIDERS = new Set([
  'bale',
  'telegram',
  'rubika',
  'webchat',
  'plugin',
  ...SMS_PROVIDERS,
]);
const SMS_NUMBER = /^\+\d{8,15}$/;

function replySubject(subject: string | null) {
  if (!subject) return t('inbox.reply.subject');
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`.slice(0, 998);
}

function sendPayload(conversation: InboxConversation, input: Reply & { subject: string | null }) {
  const common = {
    account_id: conversation.account_id,
    text: input.text,
    client_msg_id: input.client_msg_id,
  };
  if (conversation.provider === 'email')
    return {
      ...common,
      channel: 'email',
      to: conversation.external_chat_id,
      subject: input.subject,
      purpose: 'service',
    };
  const chatId = conversation.external_chat_id;
  if (SMS_PROVIDERS.has(conversation.provider) && !SMS_NUMBER.test(chatId)) return null;
  if (CHAT_PROVIDERS.has(conversation.provider))
    return { ...common, channel: conversation.provider, chat_id: chatId };
  return null;
}

export interface Outbound {
  conversation: InboxConversation;
  text: string;
  clientMsgId: string;
  author: { type: 'agent' | 'ai' | 'system'; id: string | null };
  traceId?: string | null;
  correlationId: string;
}

async function insertOutbound(tx: ClientBase, input: Outbound & { subject: string | null }) {
  const { conversation } = input;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, client_msg_id,
       author_type, author_id, subject, body, ai_trace_id)
     VALUES ($1, $2, $3, 'out', $4, $5, $6, $7, $8, $9)
     ON CONFLICT (conversation_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      conversation.tenant_id,
      conversation.id,
      conversation.account_id,
      input.clientMsgId,
      input.author.type,
      input.author.id,
      input.subject,
      input.text,
      input.traceId ?? null,
    ],
  );
  return rows[0]?.id;
}

/** Writes an outbound message and its `message.send.requested.v1` (not yet in the outbox). */
export async function queueOutbound(
  tx: ClientBase,
  input: Outbound,
): Promise<{ messageId: string; event: EventEnvelope } | { problem: string }> {
  const { conversation } = input;
  const email = conversation.provider === 'email';
  const subject = email ? replySubject(await lastSubject(tx, conversation.id)) : null;
  const body = { text: input.text, client_msg_id: input.clientMsgId };
  const payload = sendPayload(conversation, { ...body, subject });
  if (!payload) return { problem: 'UNSUPPORTED_CHANNEL' };
  const messageId = await insertOutbound(tx, { ...input, subject });
  if (!messageId) return { problem: 'DUPLICATE_CLIENT_MSG_ID' };
  const actor =
    input.author.type === 'agent'
      ? { type: 'user' as const, id: input.author.id ?? 'unknown' }
      : { type: 'service' as const, id: 'ai-responder' };
  const event = createEvent({
    tenant_id: conversation.tenant_id,
    event_type: 'message.send.requested.v1',
    schema_version: 1,
    aggregate_type: 'message',
    aggregate_id: messageId,
    aggregate_version: 1,
    correlation_id: input.correlationId,
    actor,
    payload,
  });
  return { messageId, event };
}

async function existingReply(tx: ClientBase, conversationId: string, clientMsgId: string) {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM chnl.message WHERE conversation_id = $1 AND client_msg_id = $2',
    [conversationId, clientMsgId],
  );
  return rows[0]?.id;
}

const refusal = (code: string): Outcome => ({
  problem: { status: code === 'UNSUPPORTED_CHANNEL' ? 422 : 409, code },
});

export function sendReply(body: Reply) {
  return async (
    tx: ClientBase,
    conversation: InboxConversation,
    context: WorkContext,
  ): Promise<Outcome> => {
    const repeated = await existingReply(tx, conversation.id, body.client_msg_id);
    if (repeated) return { unchanged: true, messageId: repeated };
    if (conversation.handled_by === 'closed')
      return { problem: { status: 409, code: 'CONVERSATION_CLOSED' } };
    const authorId = context.access.userId;
    const queued = await queueOutbound(tx, {
      conversation,
      text: body.text,
      clientMsgId: body.client_msg_id,
      author: { type: 'agent', id: authorId },
      correlationId: context.correlationId,
    });
    if ('problem' in queued) return refusal(queued.problem);
    const { messageId } = queued;
    await tx.query(
      `UPDATE chnl.conversation
          SET sla_due_at = NULL, sla_breached_at = NULL, last_message_at = now(),
              handled_by = CASE WHEN handled_by = 'ai' THEN 'human' ELSE handled_by END,
              version = version + 1
        WHERE id = $1`,
      [conversation.id],
    );
    // The reply text stays out of the audit trail (it may hold customer details).
    return {
      change: 'replied',
      details: { message_id: messageId },
      messageId,
      events: [queued.event],
    };
  };
}
