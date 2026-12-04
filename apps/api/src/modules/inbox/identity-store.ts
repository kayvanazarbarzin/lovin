// Conversation identity reads and agent decisions (T-207): every read is scoped by
// `channels.inbox.assign` on the conversation (team / assignee), so another team sees neither the
// link nor the suggestions. Confirm links the channel identity to the suggested contact as
// `agent_confirmed`; unlink ends the identity link for every later conversation too.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { ClientBase } from 'pg';
import { channelIdentity, linkIdentity, setIdentity } from './identity.ts';

export const ASSIGN = 'channels.inbox.assign' as const;

export interface ScopedConversation {
  id: string;
  tenant_id: string;
  identity_id: string | null;
  external_chat_id: string;
  provider: string;
}

export async function scopedConversation(
  tx: ClientBase,
  input: { access: Access; id: string; lock?: boolean },
) {
  const filter = scopeFilter(input.access, ASSIGN, {
    columns: { tenant: 'c.tenant_id', team: 'c.team_id', assignee: 'c.assignee_id' },
    firstParameter: 2,
  });
  const { rows } = await tx.query<ScopedConversation>(
    `SELECT c.id, c.tenant_id, c.identity_id, c.external_chat_id, a.provider
       FROM chnl.conversation c JOIN chnl.account a ON a.id = c.account_id
      WHERE c.id = $1 AND ${filter.text} ${input.lock ? 'FOR UPDATE OF c' : ''}`,
    [input.id, ...filter.values],
  );
  return rows[0];
}

async function pendingSuggestions(tx: ClientBase, conversationId: string) {
  const { rows } = await tx.query<{
    id: string;
    crm_contact_id: string;
    confidence: string;
    reason: string;
  }>(
    `SELECT id, crm_contact_id, confidence, reason FROM cust.identity_suggestion
      WHERE conversation_id = $1 AND status = 'pending' ORDER BY confidence DESC, id`,
    [conversationId],
  );
  return rows;
}

export async function identityView(tx: ClientBase, conversation: ScopedConversation) {
  const contactId = (recordId: string) =>
    recordAggregateId(conversation.tenant_id, 'contact', recordId);
  const linked = await tx.query<{
    id: string;
    crm_contact_id: string;
    confidence: string;
    verification: string;
  }>(
    `SELECT id, crm_contact_id, confidence, verification FROM cust.identity
      WHERE id = $1 AND unlinked_at IS NULL`,
    [conversation.identity_id],
  );
  const suggestions = await pendingSuggestions(tx, conversation.id);
  const link = linked.rows[0];
  return {
    linked: link
      ? {
          identity_id: link.id,
          contact_id: contactId(link.crm_contact_id),
          confidence: Number(link.confidence),
          verification: link.verification,
        }
      : null,
    suggestions: suggestions.map((row) => ({
      id: row.id,
      contact_id: contactId(row.crm_contact_id),
      confidence: Number(row.confidence),
      reason: row.reason,
    })),
  };
}

/** Pending suggestion of this conversation → linked identity; others of it are dismissed. */
export async function confirmSuggestion(
  tx: ClientBase,
  input: { conversation: ScopedConversation; suggestionId: string; actorId: string },
) {
  const { conversation } = input;
  const identity = channelIdentity(conversation.provider, conversation.external_chat_id);
  const { rows } = await tx.query<{ crm_contact_id: string }>(
    `UPDATE cust.identity_suggestion SET status = 'confirmed', decided_at = now()
      WHERE id = $1 AND conversation_id = $2 AND status = 'pending' RETURNING crm_contact_id`,
    [input.suggestionId, conversation.id],
  );
  const contactId = rows[0]?.crm_contact_id;
  if (!contactId || !identity) return null;
  await tx.query(
    `UPDATE cust.identity_suggestion SET status = 'dismissed', decided_at = now()
      WHERE conversation_id = $1 AND status = 'pending'`,
    [conversation.id],
  );
  const identityId = await linkIdentity(tx, {
    tenantId: conversation.tenant_id,
    identity,
    contactId,
    confidence: 1,
    verification: 'agent_confirmed',
    linkedBy: input.actorId,
  });
  return { row: await setIdentity(tx, conversation.id, identityId), identityId };
}

export async function unlinkIdentity(tx: ClientBase, conversation: ScopedConversation) {
  await tx.query(
    'UPDATE cust.identity SET unlinked_at = now() WHERE id = $1 AND unlinked_at IS NULL',
    [conversation.identity_id],
  );
  return setIdentity(tx, conversation.id, null);
}
