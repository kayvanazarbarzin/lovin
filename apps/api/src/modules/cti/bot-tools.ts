// Voice bot data tools (T-560, ADR-014 §5; owner 2026-12-18): three actions the voice bot takes on
// the live call it talks on, found by the caller channel's id as the hand-off finds it (not yet with
// an agent, in the principal's scope, locked). The caller is matched to a contact by number (the
// best identity with a contact, as the end-of-call follow-up); each tool acts on that contact only,
// so a caller hears nothing of another customer's cases, and a caller with no contact is refused
// (the bot hands off; audited as denied). Case status: the contact's open cases, newest first, at most three, audited
// as a read. A case or a callback task is opened by the bot's service principal (the starters audit
// it). Texts are masked as transcripts are (T-522) before they are stored. A case or a callback
// links the call to it (set once), so the end-of-call follow-up opens no callback task; a status
// read resolves nothing and links nothing (a missed call after it still gets its callback, and a
// survey score does not land on an old case).
import { t } from '@lavin/i18n';
import { readCallFollowUp } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { openCase, openCasesOf } from '../support/index.ts';
import { openSystemTask } from '../tasks/index.ts';
import { CALL_AGENT_JOINS, callScope } from './call-scope.ts';
import { dueOf } from './follow-up.ts';
import type { HandoffActor, HandoffTurn } from './handoff.ts';
import { redactSegments } from './redact.ts';

export const CONTACT_VIEW = 'crm.contact.view';
export const CASE_VIEW = 'support.case.view';
export const CASE_CREATE = 'support.case.create';
export const TASK_CREATE = 'tasks.task.create';
export const SUBJECT_MAX = 200;

interface BotCall {
  id: string;
  tenant_id: string;
  caller_number: string | null;
  contact_ref: string | null;
  identity_id: string | null;
}

type Refused = { kind: 'missing' | 'no_contact' | 'no_board' };
export interface CaseLine {
  number: number;
  status: string;
}

/** The live call in scope of `permission` with its caller's contact, or why the tool cannot act. */
async function botCall(
  tx: ClientBase,
  actor: HandoffActor,
  input: { channelId: string; permission: string },
) {
  const scope = callScope(actor.access, input.permission, 2);
  const { rows } = await tx.query<BotCall>(
    `SELECT c.id, c.tenant_id, c.caller_number, i.crm_contact_id AS contact_ref,
            i.id AS identity_id
       FROM call.call c ${CALL_AGENT_JOINS}
       LEFT JOIN LATERAL (SELECT id, crm_contact_id FROM cust.identity
                           WHERE tenant_id = c.tenant_id AND unlinked_at IS NULL
                             AND (id = c.identity_id
                                  OR (identity_type = 'phone' AND identity_value = c.caller_number))
                           ORDER BY id = c.identity_id DESC, confidence DESC LIMIT 1) i ON true
      WHERE c.linkedid = $1 AND c.ended_at IS NULL AND c.agent_user_id IS NULL AND ${scope.text}
      FOR UPDATE OF c`,
    [input.channelId, ...scope.values],
  );
  // Two live calls with one linkedid (two PBXs of a tenant) cannot be told apart: refuse.
  if (rows.length !== 1) return { kind: 'missing' as const };
  const call = rows[0] as BotCall;
  if (call.contact_ref) return { kind: 'found' as const, call, contactId: call.contact_ref };
  await audit(tx, actor, {
    call,
    action: input.permission,
    outcome: 'denied',
    changes: { reason: 'no_contact' },
  });
  return { kind: 'no_contact' as const };
}

/** The audit row of a tool call on the call itself (a read, or a refusal). */
const audit = (
  tx: ClientBase,
  actor: HandoffActor,
  input: {
    call: BotCall;
    action: string;
    outcome: 'success' | 'denied' | 'error';
    changes: Record<string, unknown>;
  },
) =>
  writeAudit(tx, {
    tenant_id: input.call.tenant_id,
    actor_type: 'service',
    actor_id: actor.id,
    action: input.action,
    entity_type: 'cti.call',
    entity_id: input.call.id,
    changes: input.changes,
    outcome: input.outcome,
    correlation_id: actor.correlationId,
  });

/** Points the call at what the bot did for it, once; the end-of-call follow-up then leaves it. */
const link = (tx: ClientBase, call: BotCall, target: { type: 'case' | 'task'; id: string }) =>
  tx.query(
    `UPDATE call.call SET related_type = $2, related_id = $3, identity_id = COALESCE(identity_id, $4)
      WHERE id = $1 AND related_id IS NULL`,
    [call.id, target.type, target.id, call.identity_id],
  );

const actorOf = (actor: HandoffActor) => ({ type: 'service' as const, id: actor.id });

/** The matched caller's open cases; the read is audited even when there is none. */
export async function botCaseStatus(
  tx: ClientBase,
  actor: HandoffActor,
  channelId: string,
): Promise<Refused | { kind: 'listed'; cases: CaseLine[] }> {
  const found = await botCall(tx, actor, { channelId, permission: CASE_VIEW });
  if (found.kind !== 'found') return found;
  const cases = await openCasesOf(tx, actor.access, { contactId: found.contactId, limit: 3 });
  const changes = { case_ids: cases.map((row) => row.id) };
  await audit(tx, actor, { call: found.call, action: CASE_VIEW, outcome: 'success', changes });
  return { kind: 'listed', cases: cases.map(({ number, status }) => ({ number, status })) };
}

const masked = (text: string) => redactSegments([{ text }]).segments[0]?.text ?? '';

/** A complaint case for the matched caller with what the caller said it is about. */
export async function botCreateCase(
  tx: ClientBase,
  actor: HandoffActor,
  input: { channelId: string; subject: string },
): Promise<Refused | { kind: 'opened'; id: string; number: number }> {
  const found = await botCall(tx, actor, { channelId: input.channelId, permission: CASE_CREATE });
  if (found.kind !== 'found') return found;
  const opened = await openCase(tx, {
    tenantId: found.call.tenant_id,
    title: t('cti.bot.caseTitle', { subject: masked(input.subject) }),
    source: 'phone',
    sourceRef: found.call.id,
    crmContactId: found.contactId,
    teamId: null,
    assigneeId: null,
    actor: actorOf(actor),
    correlationId: actor.correlationId,
  });
  await link(tx, found.call, { type: 'case', id: opened.id });
  return { kind: 'opened', id: opened.id, number: Number(opened.number) };
}

const SPEAKERS = { caller: 'cti.bot.turnCaller', bot: 'cti.bot.turnBot' } as const;

/** A callback task on the missed-call board for the matched caller, with the call's turns. */
export async function botCallback(
  tx: ClientBase,
  actor: HandoffActor,
  input: { channelId: string; turns: HandoffTurn[] },
): Promise<Refused | { kind: 'opened'; id: string }> {
  const found = await botCall(tx, actor, { channelId: input.channelId, permission: TASK_CREATE });
  if (found.kind !== 'found') return found;
  const rules = await readCallFollowUp(tx, found.call.tenant_id);
  const lines = redactSegments(input.turns).segments.map(({ role, text }) =>
    t(SPEAKERS[role], { text }),
  );
  const id = await openSystemTask(tx, {
    tenantId: found.call.tenant_id,
    boardKey: rules.missed_call_board,
    title: t('cti.bot.callbackTitle', {
      caller: found.call.caller_number ?? t('cti.followUp.unknownCaller'),
    }),
    description: lines.join('\n'),
    related: { type: 'contact', id: found.contactId },
    actorId: actor.id,
    actorType: 'service',
    correlationId: actor.correlationId,
    dueAt: await dueOf(tx, { tenant_id: found.call.tenant_id, ended_at: null }, rules),
  });
  if (!id) {
    const changes = { reason: 'no_board', board: rules.missed_call_board };
    await audit(tx, actor, { call: found.call, action: TASK_CREATE, outcome: 'error', changes });
    return { kind: 'no_board' };
  }
  await link(tx, found.call, { type: 'task', id });
  return { kind: 'opened', id };
}
