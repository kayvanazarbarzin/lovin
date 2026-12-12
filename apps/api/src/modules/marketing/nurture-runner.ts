// The nurture runner (T-514, worker state machine — not BPMN, see DECISIONS): claims due active
// enrolments under a lease, then runs one step of each in its own transaction that re-checks the
// lease: the step's log row, its send request (client_msg_id derived from enrolment and step, so
// the channel gateway sends it at most once), its events and the enrolment's next state commit
// together. A worker killed before the commit leaves nothing; the lease expires and the step runs
// again. Before every step the program's conversion (`exit_on`) is checked. A send to a contact who
// withdrew marketing consent on the channel ends the enrolment (unsubscribed); one with no consent
// or no address is skipped and logged.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import {
  emit,
  exit,
  later,
  log,
  moveTo,
  uuidOf,
  type Context,
  type Enrollment,
} from './nurture-context.ts';
import { sendGate } from './nurture-gates.ts';
import { happened } from './nurture-signals.ts';
import { after, messageText, steps as stepsSchema, type Step } from './nurture-steps.ts';
import { pageBase } from './seo.ts';

export interface RunOptions {
  webUrl: string;
  now?: Date;
  owner?: string;
  leaseMs?: number;
  limit?: number;
  /** Test hook: runs inside a send's transaction after its request is written. */
  afterSend?: () => void;
}

/** Marks up to `limit` due enrolments as this owner's for `leaseMs`; returns their ids. */
export async function claimDue(
  pool: Pool,
  input: { now: Date; owner: string; leaseMs: number; limit: number },
) {
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE mktg.nurture_enrollment SET lease_owner = $2, lease_until = $3
      WHERE id IN (SELECT id FROM mktg.nurture_enrollment
                    WHERE status = 'active' AND next_run_at <= $1
                      AND (lease_until IS NULL OR lease_until < $1)
                    ORDER BY next_run_at, id LIMIT $4 FOR UPDATE SKIP LOCKED)
      RETURNING id`,
    [input.now, input.owner, new Date(input.now.getTime() + input.leaseMs), input.limit],
  );
  return rows.map((row) => row.id);
}

async function waitStep(context: Context, step: Step & { type: 'wait' }) {
  const due = after(context.row.step_started_at, step.hours);
  if (context.now < due) return later(context, due);
  await log(context, { kind: 'wait', outcome: 'waited' });
  return moveTo(context, context.row.step_index + 1);
}

/** The send request (the channel gateway's at-most-once key is `client_msg_id`). */
type Chosen = { channel: string; accountId: string; address: string };

async function requestSend(context: Context, step: Step & { type: 'send' }, chosen: Chosen) {
  const { row } = context;
  const { address } = chosen;
  const messageId = uuidOf(`nurture:${row.id}:${row.step_index}`);
  const base = await pageBase(context.tx, row.tenant_id, context.webUrl);
  const text = messageText({ step, base, enrollmentId: row.id });
  const target =
    chosen.channel === 'email'
      ? { to: address, subject: step.subject ?? null, purpose: 'marketing' }
      : { chat_id: address };
  await writeOutbox(
    context.tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: 'message.send.requested.v1',
      schema_version: 1,
      aggregate_type: 'nurture_enrollment',
      aggregate_id: row.id,
      aggregate_version: row.step_index + 1,
      correlation_id: messageId,
      actor: { type: 'system', id: 'nurture' },
      payload: {
        channel: chosen.channel,
        account_id: chosen.accountId,
        text,
        ...target,
        client_msg_id: messageId,
      },
    }),
  );
  return messageId;
}

async function sendStep(context: Context, step: Step & { type: 'send' }) {
  const { row } = context;
  const gate = await sendGate(context, step, context.program);
  if (gate.kind === 'later') return later(context, gate.at);
  if (gate.kind === 'unsubscribed') {
    await log(context, { kind: 'send', outcome: 'skipped', reason: 'opted_out' });
    return exit(context, 'unsubscribed');
  }
  if (gate.kind === 'skip') {
    await log(context, { kind: 'send', outcome: 'skipped', reason: gate.reason });
    return moveTo(context, row.step_index + 1);
  }
  const messageId = await requestSend(context, step, gate);
  await log(context, { kind: 'send', outcome: 'sent', messageId, channel: gate.channel });
  await emit(context, 'marketing.nurture.step_sent.v1', {
    step_index: row.step_index,
    channel: gate.channel,
    message_id: messageId,
  });
  context.afterSend?.();
  return moveTo(context, row.step_index + 1);
}

async function branchStep(context: Context, step: Step & { type: 'branch' }) {
  const { row } = context;
  const query = {
    tenantId: row.tenant_id,
    contactId: row.crm_contact_id,
    enrollmentId: row.id,
    since: row.entered_at,
  };
  if (await happened(context.pool, step.event, query)) {
    await log(context, { kind: 'branch', outcome: 'branched', reason: 'then' });
    return moveTo(context, step.then);
  }
  const deadline = after(row.step_started_at, step.within_hours);
  if (context.now < deadline)
    return later(context, new Date(Math.min(deadline.getTime(), after(context.now, 1).getTime())));
  await log(context, { kind: 'branch', outcome: 'branched', reason: 'else' });
  return moveTo(context, step.else);
}

async function runOne(context: Context, exitOn: string | null) {
  const { row } = context;
  const since = {
    tenantId: row.tenant_id,
    contactId: row.crm_contact_id,
    enrollmentId: row.id,
    since: row.entered_at,
  };
  if (
    exitOn &&
    (await happened(context.pool, exitOn === 'deal_won' ? 'deal_won' : 'form_submitted', since))
  )
    return exit(context, 'converted');
  const step = context.steps[row.step_index];
  if (!step) return exit(context, 'completed');
  if (step.type === 'wait') return waitStep(context, step);
  if (step.type === 'send') return sendStep(context, step);
  if (step.type === 'branch') return branchStep(context, step);
  await log(context, { kind: 'exit', outcome: 'exited' });
  return exit(context, 'completed');
}

async function lockedStep(tx: ClientBase, id: string, owner: string) {
  const { rows } = await tx.query<
    Enrollment & {
      steps: unknown;
      exit_on: string | null;
      program_status: string;
      topic: string | null;
      max_per_hour: number | null;
    }
  >(
    `SELECT e.id, e.tenant_id, e.program_id, e.version_number, e.crm_contact_id, e.step_index,
            e.step_started_at, e.entered_at, v.steps, p.exit_on, p.status AS program_status,
            p.topic, p.max_per_hour
       FROM mktg.nurture_enrollment e
       JOIN mktg.nurture_program p ON p.id = e.program_id
       JOIN mktg.nurture_version v ON v.program_id = e.program_id AND v.number = e.version_number
      WHERE e.id = $1 AND e.lease_owner = $2 AND e.status = 'active' FOR UPDATE OF e`,
    [id, owner],
  );
  return rows[0];
}

/** One step of one claimed enrolment; false when the lease was lost or the program is paused. */
export async function runStep(
  pool: Pool,
  id: string,
  input: { webUrl: string; now: Date; owner: string; afterSend?: (() => void) | undefined },
) {
  return transaction(pool, async (tx) => {
    const found = await lockedStep(tx, id, input.owner);
    if (!found) return false;
    const { steps, exit_on: exitOn, program_status: status, topic, max_per_hour, ...row } = found;
    const context: Context = {
      tx,
      pool,
      row,
      steps: stepsSchema.parse(steps),
      now: input.now,
      webUrl: input.webUrl,
      program: { topic, maxPerHour: max_per_hour },
      afterSend: input.afterSend,
    };
    if (status !== 'active') {
      await later(context, after(input.now, 1));
      return false;
    }
    await runOne(context, exitOn);
    return true;
  });
}

/** Claims due enrolments and runs one step of each; returns how many ran a step. */
export async function runNurture(pool: Pool, options: RunOptions) {
  const now = options.now ?? new Date();
  const owner = options.owner ?? randomUUID();
  const ids = await claimDue(pool, {
    now,
    owner,
    leaseMs: options.leaseMs ?? 60_000,
    limit: options.limit ?? 50,
  });
  let ran = 0;
  for (const id of ids)
    if (
      await runStep(pool, id, { webUrl: options.webUrl, now, owner, afterSend: options.afterSend })
    )
      ran += 1;
  return ran;
}
