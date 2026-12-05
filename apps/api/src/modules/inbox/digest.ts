// Plain-text transcript of a conversation for AI summaries and suggestions (T-306). Scoped with the
// same rule as GET /inbox/conversations/{id}: undefined when the caller may not view it.
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { findConversation, VIEW } from './conversations.ts';
import { threadMessages } from './thread.ts';

const SPEAKER = { contact: 'customer', agent: 'agent', ai: 'assistant', system: 'system' } as const;
const MAX_BODY = 2_000;

export async function conversationDigest(pool: Pool, access: Access, id: string) {
  const conversation = await findConversation(pool, { access, permission: VIEW, id });
  if (!conversation) return undefined;
  const { items } = await threadMessages(pool, { conversationId: id });
  return items
    .filter((message) => message.body || message.subject)
    .map((message) => {
      const speaker = message.direction === 'note' ? 'internal note' : SPEAKER[message.author_type];
      const text = [message.subject, message.body].filter(Boolean).join(' — ');
      return `[${message.created_at}] ${speaker}: ${text.slice(0, MAX_BODY)}`;
    })
    .join('\n');
}
