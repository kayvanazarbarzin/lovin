// call.ended.v1 → follow-up work (T-217, PRD CTI-005, E11.F5), run inbox-deduplicated:
// - a call that waited in a complaint queue (`cti.follow_up.complaint_queues`) → a complaint case
//   through the support case starter, so BPM-COMPLAINT-01 and its SLA timer start from it;
// - otherwise an inbound call no agent answered → a callback task on the team board: a caller who
//   gave up in a queue or chose the queue menu's callback (T-520) ends unanswered the same way; with
//   `feature.cti.queues` the task is due `callback_due_minutes` after the call ended.
// Both point at the caller's contact (best phone match) and the call row points back at them
// (`related_type/related_id`, set once), so a replayed or duplicated event opens nothing new.
import type { EventHandler } from '@lavin/events';
import { t } from '@lavin/i18n';
import { isFeatureEnabled, readCallFollowUp, type CallFollowUp } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { openCase } from '../support/index.ts';
import { openSystemTask } from '../tasks/index.ts';
import { scoreLinkedCase } from './call-survey.ts';

const ACTOR = 'cti-follow-up';

interface EndedCall {
  id: string;
  tenant_id: string;
  direction: string;
  caller_number: string | null;
  queue: string | null;
  extension: string | null;
  agent_user_id: string | null;
  related_id: string | null;
  contact_ref: string | null;
  identity_id: string | null;
  ended_at: Date | null;
  csat: number | null;
}

/** The call, locked, with its caller's best phone match (the call's own identity first). */
export async function lockCall(tx: ClientBase, tenantId: string, callId: string) {
  const { rows } = await tx.query<EndedCall>(
    `SELECT c.id, c.tenant_id, c.direction, c.caller_number, c.queue, c.extension, c.agent_user_id,
            c.related_id, i.crm_contact_id AS contact_ref, i.id AS identity_id, c.ended_at, c.csat
       FROM call.call c
       LEFT JOIN LATERAL (SELECT id, crm_contact_id FROM cust.identity
                           WHERE tenant_id = c.tenant_id AND unlinked_at IS NULL
                             AND (id = c.identity_id OR (identity_type = 'phone' AND identity_value = c.caller_number))
                           ORDER BY id = c.identity_id DESC, confidence DESC LIMIT 1) i ON true
      WHERE c.id = $1 AND c.tenant_id = $2 FOR UPDATE OF c`,
    [callId, tenantId],
  );
  return rows[0];
}

const callerOf = (call: EndedCall) => call.caller_number ?? t('cti.followUp.unknownCaller');

/** The answering agent's team (the case's team and assignee); none for an unanswered call. */
export async function agentTeam(tx: ClientBase, userId: string | null) {
  if (!userId) return null;
  const { rows } = await tx.query<{ team_id: string }>(
    'SELECT team_id FROM orgs.team_member WHERE user_id = $1 ORDER BY team_id LIMIT 1',
    [userId],
  );
  return rows[0]?.team_id ?? null;
}

async function complaintCase(tx: ClientBase, call: EndedCall, correlationId: string) {
  const opened = await openCase(tx, {
    tenantId: call.tenant_id,
    title: t('cti.followUp.complaintTitle', { caller: callerOf(call) }),
    source: 'phone',
    sourceRef: call.id,
    ...(call.contact_ref ? { crmContactId: call.contact_ref } : {}),
    teamId: await agentTeam(tx, call.agent_user_id),
    assigneeId: call.agent_user_id,
    actor: { type: 'system', id: ACTOR },
    correlationId,
  });
  return { type: 'case', id: opened.id };
}

/** The callback's due time: with `feature.cti.queues`, minutes after the call ended (or now). */
export async function dueOf(
  tx: ClientBase,
  call: Pick<EndedCall, 'tenant_id' | 'ended_at'>,
  rules: CallFollowUp,
) {
  if (!(await isFeatureEnabled(tx, call.tenant_id, 'feature.cti.queues'))) return null;
  const ended = call.ended_at ?? new Date();
  return new Date(ended.getTime() + rules.callback_due_minutes * 60_000);
}

async function callbackTask(
  tx: ClientBase,
  call: EndedCall,
  input: { rules: CallFollowUp; correlationId: string },
) {
  const { rules, correlationId } = input;
  const boardKey = rules.missed_call_board;
  const id = await openSystemTask(tx, {
    tenantId: call.tenant_id,
    boardKey,
    title: t('cti.followUp.callbackTitle', { caller: callerOf(call) }),
    related: call.contact_ref
      ? { type: 'contact', id: call.contact_ref }
      : { type: 'call', id: call.id },
    actorId: ACTOR,
    correlationId,
    dueAt: await dueOf(tx, call, rules),
  });
  // Thrown, so the event is retried and then parked in the DLQ for a replay once the board exists.
  if (!id) throw new Error(`cti follow-up: tenant has no board "${boardKey}"`);
  return { type: 'task', id };
}

export function callFollowUp(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'call.ended.v1') return;
    const call = await lockCall(tx, event.tenant_id, event.aggregate_id);
    if (!call || call.direction !== 'inbound' || call.related_id) return;
    const rules = await readCallFollowUp(tx, call.tenant_id);
    const complaint = call.queue !== null && rules.complaint_queues.includes(call.queue);
    if (!complaint && call.extension !== null) return;
    const link = complaint
      ? await complaintCase(tx, call, event.correlation_id)
      : await callbackTask(tx, call, { rules, correlationId: event.correlation_id });
    await tx.query(
      `UPDATE call.call SET related_type = $2, related_id = $3,
              identity_id = COALESCE(identity_id, $4)
        WHERE id = $1`,
      [call.id, link.type, link.id, call.identity_id],
    );
    // A survey answered before the case existed (T-521) scores the new case now.
    const linked = { ...call, related_type: link.type, related_id: link.id };
    await scoreLinkedCase(tx, linked, event.correlation_id);
  };
}
