// Inbound conversation routing (T-206): consumer of `message.received.v1`, run by apps/worker. In the
// consumer's transaction (evnt.inbox dedupe, so a replayed delivery changes nothing) it locks the
// conversation and decides: first message → `opened`; message on a closed conversation → `reopened`
// (back to the assignee if any or after an AI handoff, else to AI); otherwise `message`. The first-response SLA starts
// whenever no response is pending (`sla_due_at` empty), in the tenant's working time
// (`inbox.first_response`, default PT1H). Each routed message writes one `inbox.conversation.updated.v1`.
// A message on a conversation merged into another (T-209) routes that target instead.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { activeValues, INBOX_FIRST_RESPONSE } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { tenantDueAt } from '../support/index.ts';

export const CONVERSATION_UPDATED = 'inbox.conversation.updated.v1';
const DEFAULT_FIRST_RESPONSE = 'PT1H';

export interface ConversationRow {
  id: string;
  account_id: string;
  handled_by: 'ai' | 'human' | 'closed';
  assignee_id: string | null;
  team_id: string | null;
  sla_due_at: Date | null;
  opened_at: Date | null;
  /** Set by an AI handoff (T-309): the AI never answers this conversation again. */
  ai_stopped_at: Date | null;
  version: number;
}

export type Change =
  | 'opened'
  | 'reopened'
  | 'message'
  | 'identity_linked'
  | 'identity_unlinked'
  // Inbox actions (T-209).
  | 'assigned'
  | 'tagged'
  | 'note'
  | 'replied'
  | 'takeover'
  | 'merged';

export const CONVERSATION_COLUMNS =
  'id, account_id, handled_by, assignee_id, team_id, sla_due_at, opened_at, ai_stopped_at, version';

export async function lockConversation(
  tx: ClientBase,
  tenantId: string,
  id: string,
): Promise<ConversationRow | undefined> {
  const { rows } = await tx.query<ConversationRow & { merged_into_id: string | null }>(
    `SELECT ${CONVERSATION_COLUMNS}, merged_into_id
       FROM chnl.conversation WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [id, tenantId],
  );
  const row = rows[0];
  // Merges are flat (a target is never merged itself), so one hop is enough.
  return row?.merged_into_id ? lockConversation(tx, tenantId, row.merged_into_id) : row;
}

export async function firstResponseDue(tx: ClientBase, tenantId: string, start: Date) {
  const values = await activeValues(tx, tenantId, 'prod', [INBOX_FIRST_RESPONSE]);
  const value = values.get(INBOX_FIRST_RESPONSE)?.value;
  const duration = typeof value === 'string' ? value : DEFAULT_FIRST_RESPONSE;
  return tenantDueAt(tx, { tenantId, start, duration });
}

function nextState(row: ConversationRow) {
  const change: Change =
    row.opened_at === null ? 'opened' : row.handled_by === 'closed' ? 'reopened' : 'message';
  const toHuman = row.assignee_id !== null || row.ai_stopped_at !== null;
  const handledBy = change === 'reopened' ? (toHuman ? 'human' : 'ai') : row.handled_by;
  return { change, handledBy };
}

/** `inbox.conversation.updated.v1` for `row` (after the change), caused by `cause`. */
export function conversationUpdated(
  cause: Pick<EventEnvelope, 'tenant_id' | 'correlation_id'> & { event_id?: string },
  row: ConversationRow,
  detail: { change: Change; messageId?: string | undefined; actor?: EventEnvelope['actor'] },
) {
  return createEvent({
    tenant_id: cause.tenant_id,
    event_type: CONVERSATION_UPDATED,
    schema_version: 1,
    aggregate_type: 'conversation',
    aggregate_id: row.id,
    aggregate_version: row.version,
    correlation_id: cause.correlation_id,
    ...(cause.event_id ? { causation_id: cause.event_id } : {}),
    actor: detail.actor ?? { type: 'service', id: 'inbox-router' },
    payload: {
      conversation_id: row.id,
      account_id: row.account_id,
      message_id: detail.messageId ?? null,
      change: detail.change,
      handled_by: row.handled_by,
      assignee_id: row.assignee_id,
      team_id: row.team_id,
      sla_due_at: row.sla_due_at?.toISOString() ?? null,
    },
  });
}

export function inboxRouter(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'message.received.v1') return;
    const conversationId = (event.payload as { conversation_id?: unknown }).conversation_id;
    if (typeof conversationId !== 'string') return;
    const row = await lockConversation(tx, event.tenant_id, conversationId);
    if (!row) return;
    const { change, handledBy } = nextState(row);
    const now = new Date();
    const due = row.sla_due_at && change === 'message' ? row.sla_due_at : null;
    const slaDueAt = due ?? (await firstResponseDue(tx, event.tenant_id, now));
    const { rows } = await tx.query<ConversationRow>(
      `UPDATE chnl.conversation
          SET handled_by = $2, sla_due_at = $3, version = version + 1,
              sla_breached_at = CASE WHEN $3::timestamptz IS DISTINCT FROM sla_due_at
                                     THEN NULL ELSE sla_breached_at END,
              opened_at = CASE WHEN $4 THEN $5 ELSE opened_at END,
              last_message_at = greatest(last_message_at, $5)
        WHERE id = $1
        RETURNING ${CONVERSATION_COLUMNS}`,
      [row.id, handledBy, slaDueAt, change !== 'message', now],
    );
    const saved = rows[0];
    if (saved)
      await writeOutbox(
        tx,
        conversationUpdated(event, saved, { change, messageId: event.aggregate_id }),
      );
  };
}
