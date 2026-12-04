// Agent reply (T-209, ADR-005 §Channel 4): in one transaction the outbound `chnl.message` (author =
// agent, `client_msg_id` from the caller) and `message.send.requested.v1` are written, the pending
// first-response SLA ends, and an AI-handled conversation becomes human-handled. The channel gateway
// sends the pre-written row exactly once (claim.ts); a repeated request with the same
// `client_msg_id` writes nothing and answers the same message.
import { createEvent } from '@lavin/events';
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

const CHAT_PROVIDERS = new Set(['bale', 'telegram', 'rubika', 'webchat']);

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
  if (CHAT_PROVIDERS.has(conversation.provider))
    return { ...common, channel: conversation.provider, chat_id: conversation.external_chat_id };
  return null;
}

async function insertReply(
  tx: ClientBase,
  input: {
    conversation: InboxConversation;
    body: Reply;
    subject: string | null;
    authorId: string | null;
  },
) {
  const { conversation, body } = input;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, client_msg_id,
       author_type, author_id, subject, body)
     VALUES ($1, $2, $3, 'out', $4, 'agent', $5, $6, $7)
     ON CONFLICT (conversation_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      conversation.tenant_id,
      conversation.id,
      conversation.account_id,
      body.client_msg_id,
      input.authorId,
      input.subject,
      body.text,
    ],
  );
  return rows[0]?.id;
}

async function existingReply(tx: ClientBase, conversationId: string, clientMsgId: string) {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM chnl.message WHERE conversation_id = $1 AND client_msg_id = $2',
    [conversationId, clientMsgId],
  );
  return rows[0]?.id;
}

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
    const email = conversation.provider === 'email';
    const subject = email ? replySubject(await lastSubject(tx, conversation.id)) : null;
    const payload = sendPayload(conversation, { ...body, subject });
    if (!payload) return { problem: { status: 422, code: 'UNSUPPORTED_CHANNEL' } };
    const authorId = context.access.userId;
    const messageId = await insertReply(tx, { conversation, body, subject, authorId });
    if (!messageId) return { problem: { status: 409, code: 'DUPLICATE_CLIENT_MSG_ID' } };
    await tx.query(
      `UPDATE chnl.conversation
          SET sla_due_at = NULL, sla_breached_at = NULL, last_message_at = now(),
              handled_by = CASE WHEN handled_by = 'ai' THEN 'human' ELSE handled_by END,
              version = version + 1
        WHERE id = $1`,
      [conversation.id],
    );
    const request = createEvent({
      tenant_id: conversation.tenant_id,
      event_type: 'message.send.requested.v1',
      schema_version: 1,
      aggregate_type: 'message',
      aggregate_id: messageId,
      aggregate_version: 1,
      correlation_id: context.correlationId,
      actor: { type: 'user', id: authorId ?? 'unknown' },
      payload,
    });
    // The reply text stays out of the audit trail (it may hold customer details).
    return { change: 'replied', details: { message_id: messageId }, messageId, events: [request] };
  };
}
