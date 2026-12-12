// The state one nurture step works on (T-514): the locked enrolment, its version's steps and the
// transaction; and what every step does with it — log once per step, emit events, move on, exit,
// or come back later. The send request's id and the events' correlation ids derive from the
// enrolment and step, so a repeated step can never send twice.
import { createHash } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { audienceQuery } from '../broadcasts/index.ts';
import type { Step } from './nurture-steps.ts';

export interface Enrollment {
  id: string;
  tenant_id: string;
  program_id: string;
  version_number: number;
  crm_contact_id: string;
  step_index: number;
  step_started_at: Date;
  entered_at: Date;
}

export interface Context {
  tx: ClientBase;
  pool: Pool;
  row: Enrollment;
  steps: Step[];
  now: Date;
  webUrl: string;
  afterSend?: (() => void) | undefined;
}

export const uuidOf = (text: string) => {
  const hex = createHash('sha256').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export async function emit(context: Context, type: string, payload: Record<string, unknown>) {
  const { row } = context;
  await writeOutbox(
    context.tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: type,
      schema_version: 1,
      aggregate_type: 'nurture_enrollment',
      aggregate_id: row.id,
      aggregate_version: row.step_index + 1,
      correlation_id: uuidOf(`${row.id}:${row.step_index}:${type}`),
      actor: { type: 'system', id: 'nurture' },
      payload: { enrollment_id: row.id, program_id: row.program_id, ...payload },
    }),
  );
}

export async function log(
  context: Context,
  entry: { kind: Step['type']; outcome: string; reason?: string; messageId?: string },
) {
  await context.tx.query(
    `INSERT INTO mktg.nurture_step_log (enrollment_id, step_index, tenant_id, kind, outcome, reason,
       message_id) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [
      context.row.id,
      context.row.step_index,
      context.row.tenant_id,
      entry.kind,
      entry.outcome,
      entry.reason ?? null,
      entry.messageId ?? null,
    ],
  );
}

/** Moves to `index` (past the last step: the program is completed). */
export async function moveTo(context: Context, index: number) {
  if (index >= context.steps.length) return exit(context, 'completed');
  await context.tx.query(
    `UPDATE mktg.nurture_enrollment SET step_index = $2, step_started_at = $3, next_run_at = $3,
       lease_owner = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
    [context.row.id, index, context.now],
  );
}

export async function exit(context: Context, reason: 'completed' | 'converted' | 'unsubscribed') {
  await context.tx.query(
    `UPDATE mktg.nurture_enrollment SET status = 'exited', exit_reason = $2, lease_owner = NULL,
       lease_until = NULL, updated_at = now() WHERE id = $1`,
    [context.row.id, reason],
  );
  await emit(context, 'marketing.nurture.exited.v1', {
    reason,
    step_index: context.row.step_index,
  });
}

export const later = (context: Context, at: Date) =>
  context.tx.query(
    `UPDATE mktg.nurture_enrollment SET next_run_at = $2, lease_owner = NULL, lease_until = NULL
      WHERE id = $1`,
    [context.row.id, at],
  );

export async function judge(context: Context, channel: string) {
  const audience = audienceQuery({
    tenantId: context.row.tenant_id,
    channel,
    cap: { max_messages: 1_000_000, period_days: 1 },
    candidates: (first) => ({
      text: `SELECT $${first}::text AS contact_id`,
      values: [context.row.crm_contact_id],
    }),
  });
  const { rows } = await context.tx.query<{ address: string | null; reason: string | null }>(
    audience.text,
    audience.values,
  );
  return rows[0] ?? { address: null, reason: 'no_address' };
}
