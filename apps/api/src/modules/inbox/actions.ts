// Inbox actions (T-209) as `Work` for `changeConversation`: each runs on the locked, in-scope
// conversation and returns what to audit. Assign and merge are supervisor actions
// (`channels.inbox.assign`); tags, notes and the AI/human takeover belong to whoever may answer the
// conversation (`channels.message.send`).
import { normalizePersian } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import type { Outcome, WorkContext } from './change.ts';
import { findConversation, type InboxConversation } from './conversations.ts';
import { ASSIGN } from './identity-store.ts';

export { ASSIGN } from './identity-store.ts';

const CLOSED = { problem: { status: 409, code: 'CONVERSATION_CLOSED' } } as const;

export const assignBody = z
  .strictObject({
    assignee_id: z.guid().nullable().optional(),
    team_id: z.guid().nullable().optional(),
  })
  .refine((body) => body.assignee_id !== undefined || body.team_id !== undefined, {
    message: 'assignee_id or team_id expected',
  });

async function inTenant(tx: ClientBase, input: { table: string; id: string; tenantId: string }) {
  const active = input.table === 'orgs.user_profile' ? "AND status = 'active'" : '';
  const { rowCount } = await tx.query(
    `SELECT 1 FROM ${input.table} WHERE id = $1 AND tenant_id = $2 ${active}`,
    [input.id, input.tenantId],
  );
  return rowCount === 1;
}

export function assign(body: z.infer<typeof assignBody>) {
  return async (tx: ClientBase, conversation: InboxConversation): Promise<Outcome> => {
    const tenantId = conversation.tenant_id;
    const assigneeId = body.assignee_id === undefined ? conversation.assignee_id : body.assignee_id;
    const teamId = body.team_id === undefined ? conversation.team_id : body.team_id;
    if (
      assigneeId &&
      !(await inTenant(tx, { table: 'orgs.user_profile', id: assigneeId, tenantId }))
    )
      return { problem: { status: 422, code: 'ASSIGNEE_UNKNOWN' } };
    if (teamId && !(await inTenant(tx, { table: 'orgs.team', id: teamId, tenantId })))
      return { problem: { status: 422, code: 'TEAM_UNKNOWN' } };
    await tx.query(
      `UPDATE chnl.conversation SET assignee_id = $2, team_id = $3, version = version + 1
        WHERE id = $1`,
      [conversation.id, assigneeId, teamId],
    );
    const before = { assignee_id: conversation.assignee_id, team_id: conversation.team_id };
    return {
      change: 'assigned',
      details: { before, after: { assignee_id: assigneeId, team_id: teamId } },
    };
  };
}

export const tagsBody = z.strictObject({
  tags: z.array(z.string().max(50)).max(20),
});

export function setTags(body: z.infer<typeof tagsBody>) {
  return async (tx: ClientBase, conversation: InboxConversation): Promise<Outcome> => {
    const cleaned = body.tags.map((tag) => normalizePersian(tag).trim()).filter(Boolean);
    const tags = [...new Set(cleaned)];
    await tx.query('UPDATE chnl.conversation SET tags = $2, version = version + 1 WHERE id = $1', [
      conversation.id,
      tags,
    ]);
    return { change: 'tagged', details: { before: conversation.tags, after: tags } };
  };
}

export const noteBody = z.strictObject({ text: z.string().trim().min(1).max(10_000) });

export function addNote(body: z.infer<typeof noteBody>) {
  return async (
    tx: ClientBase,
    conversation: InboxConversation,
    { access }: WorkContext,
  ): Promise<Outcome> => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, author_type,
         author_id, body)
       VALUES ($1, $2, $3, 'note', 'agent', $4, $5) RETURNING id`,
      [conversation.tenant_id, conversation.id, conversation.account_id, access.userId, body.text],
    );
    await tx.query('UPDATE chnl.conversation SET version = version + 1 WHERE id = $1', [
      conversation.id,
    ]);
    const messageId = rows[0]?.id as string;
    // The note text stays out of the audit trail (it may hold customer details).
    return { change: 'note', details: { message_id: messageId }, messageId };
  };
}

export const takeoverBody = z.strictObject({ handled_by: z.enum(['human', 'ai']) });

/** Human takeover: the caller becomes the assignee when nobody is; back to AI keeps the assignee. */
export function takeover(body: z.infer<typeof takeoverBody>) {
  return async (
    tx: ClientBase,
    conversation: InboxConversation,
    { access }: WorkContext,
  ): Promise<Outcome> => {
    if (conversation.handled_by === 'closed') return CLOSED;
    const assigneeId =
      body.handled_by === 'human'
        ? (conversation.assignee_id ?? access.userId)
        : conversation.assignee_id;
    await tx.query(
      // Giving the conversation back to AI is a person's decision that lifts an AI handoff stop.
      `UPDATE chnl.conversation SET handled_by = $2, assignee_id = $3, version = version + 1,
              ai_stopped_at = CASE WHEN $2 = 'ai' THEN NULL ELSE ai_stopped_at END
        WHERE id = $1`,
      [conversation.id, body.handled_by, assigneeId],
    );
    return {
      change: 'takeover',
      details: { before: conversation.handled_by, after: body.handled_by, assignee_id: assigneeId },
    };
  };
}

export const mergeBody = z.strictObject({ source_id: z.guid() });

/** Folds `source_id` (same linked contact, also in the caller's assign scope) into this one. */
export function merge(body: z.infer<typeof mergeBody>) {
  return async (
    tx: ClientBase,
    target: InboxConversation,
    { access }: WorkContext,
  ): Promise<Outcome> => {
    if (body.source_id === target.id)
      return { problem: { status: 422, code: 'MERGE_SAME_CONVERSATION' } };
    const source = await findConversation(tx, {
      access,
      permission: ASSIGN,
      id: body.source_id,
      lock: true,
    });
    if (!source) return { problem: { status: 404, code: 'NOT_FOUND' } };
    if (source.merged_into_id) return { problem: { status: 409, code: 'CONVERSATION_MERGED' } };
    if (!target.crm_contact_id || source.crm_contact_id !== target.crm_contact_id)
      return { problem: { status: 422, code: 'CONTACT_MISMATCH' } };
    await foldInto(tx, { source, target });
    return { change: 'merged', details: { source_id: source.id }, alsoUpdated: [source.id] };
  };
}

async function foldInto(
  tx: ClientBase,
  input: { source: InboxConversation; target: InboxConversation },
) {
  const { source, target } = input;
  // Keep merges flat: whatever was merged into the source now points at the target.
  await tx.query('UPDATE chnl.conversation SET merged_into_id = $2 WHERE merged_into_id = $1', [
    source.id,
    target.id,
  ]);
  await tx.query(
    `UPDATE chnl.conversation SET merged_into_id = $2, handled_by = 'closed', sla_due_at = NULL,
            version = version + 1
      WHERE id = $1`,
    [source.id, target.id],
  );
  // The earliest pending first response of the two still applies to the merged thread.
  await tx.query(
    `UPDATE chnl.conversation
        SET sla_due_at = CASE WHEN $2::timestamptz IS NULL THEN sla_due_at
                              WHEN sla_due_at IS NULL THEN $2 ELSE least(sla_due_at, $2) END,
            last_message_at = greatest(last_message_at, $3),
            version = version + 1
      WHERE id = $1`,
    [target.id, source.sla_due_at, source.last_message_at],
  );
}
