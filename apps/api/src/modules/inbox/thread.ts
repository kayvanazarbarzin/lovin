// Thread of a conversation (T-209): its messages plus those of conversations merged into it, oldest
// first, with internal notes (`direction = 'note'`, never sent) and the last delivery status of
// outbound messages. The caller has already passed the conversation's scope check.
import type { ClientBase, Pool } from 'pg';

interface MessageRow {
  id: string;
  conversation_id: string;
  direction: 'in' | 'out' | 'note';
  author_type: 'contact' | 'agent' | 'ai' | 'system';
  author_id: string | null;
  subject: string | null;
  body: string | null;
  attachments: unknown[];
  created_at: Date;
  delivery: string | null;
}

const PAGE = 100;

/** Up to 100 messages after `after` (a message id of this thread), oldest first. */
export async function threadMessages(
  db: ClientBase | Pool,
  input: { conversationId: string; after?: string | undefined },
) {
  const { rows } = await db.query<MessageRow>(
    `WITH thread AS (
       SELECT id FROM chnl.conversation WHERE id = $1 OR merged_into_id = $1),
     start AS (SELECT created_at, id FROM chnl.message WHERE id = $2)
     SELECT m.id, m.conversation_id, m.direction, m.author_type, m.author_id, m.subject, m.body,
            m.attachments, m.created_at,
            (SELECT r.status FROM chnl.delivery_receipt r WHERE r.message_id = m.id
              ORDER BY r.at DESC, r.id DESC LIMIT 1) AS delivery
       FROM chnl.message m
      WHERE m.conversation_id IN (SELECT id FROM thread)
        AND ($2::uuid IS NULL OR (m.created_at, m.id) > (SELECT created_at, id FROM start))
      ORDER BY m.created_at, m.id
      LIMIT ${PAGE + 1}`,
    [input.conversationId, input.after ?? null],
  );
  const items = rows.slice(0, PAGE).map((row) => ({
    id: row.id,
    conversation_id: row.conversation_id,
    direction: row.direction,
    author_type: row.author_type,
    author_id: row.author_id,
    subject: row.subject,
    body: row.body,
    attachments: row.attachments,
    created_at: row.created_at.toISOString(),
    delivery: row.direction === 'out' ? (row.delivery ?? 'requested') : null,
  }));
  return { items, next_after: rows.length > PAGE ? (items.at(-1)?.id ?? null) : null };
}

/** Subject of the newest inbound email of the thread, for the reply's `Re:`. */
export async function lastSubject(db: ClientBase, conversationId: string) {
  const { rows } = await db.query<{ subject: string }>(
    `SELECT subject FROM chnl.message
      WHERE conversation_id = $1 AND direction = 'in' AND subject IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
    [conversationId],
  );
  return rows[0]?.subject ?? null;
}

/** The last chat turns before message `beforeId` (customer = user, agent/AI = assistant), oldest
 * first: context for the AI first responder (T-309). Notes and empty messages are left out. */
export async function recentTurns(
  db: ClientBase,
  input: { conversationId: string; beforeId: string; limit: number },
) {
  const { rows } = await db.query<{ role: 'user' | 'assistant'; content: string }>(
    `SELECT CASE WHEN m.direction = 'in' THEN 'user' ELSE 'assistant' END AS role, m.body AS content
       FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
      WHERE (c.id = $1 OR c.merged_into_id = $1) AND m.direction IN ('in', 'out')
        AND m.body IS NOT NULL AND m.body <> '' AND m.id <> $2
        AND m.created_at <= (SELECT created_at FROM chnl.message WHERE id = $2)
      ORDER BY m.created_at DESC, m.id DESC LIMIT $3`,
    [input.conversationId, input.beforeId, input.limit],
  );
  return rows.reverse();
}
