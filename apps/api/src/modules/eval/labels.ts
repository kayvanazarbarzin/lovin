// Human labels (ADR-009 §1, PRD EVL-007, T-409): a person's verdict on one judge's question for one
// finished item of a run they may edit the suite of (`eval.suite.edit`). The judge must be in the
// run's rubric. Labels are appended (a newer one for the same item and judge supersedes the older
// for the agreement report) and never touch the judge's stored judgement. Audit +
// `eval.label.added.v1` in the same transaction; the note stays out of both (free text).
import { rubricSchema, type Rubric } from '@lavin/eval-service';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './changes.ts';
import { findRun } from './runs.ts';

export const LABEL = 'eval.suite.edit';
export const JUDGES = ['expectation', 'faithfulness', 'brand_voice', 'safety'] as const;

export const labelBody = z.object({
  judge: z.enum(JUDGES),
  verdict: z.enum(['pass', 'fail']),
  score: z.int().min(1).max(5).optional(),
  note: z.string().trim().max(2000).default(''),
});
export type LabelBody = z.output<typeof labelBody>;

export interface LabelRow {
  id: string;
  run_item_id: string;
  judge: LabelBody['judge'];
  verdict: 'pass' | 'fail';
  score: number | null;
  note: string;
  created_by: string;
  created_at: Date;
}
export type LabelRefusal = { status: 404 } | { status: 409 | 422; code: string };

async function itemOf(tx: ClientBase, input: { runId: string; itemId: string }) {
  const { rows } = await tx.query<{ status: string; rubric: unknown }>(
    `SELECT i.status, rv.rubric FROM eval.run_item i
       JOIN eval.run r ON r.id = i.run_id JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
      WHERE i.id = $1 AND i.run_id = $2`,
    [input.itemId, input.runId],
  );
  return rows[0];
}

async function record(tx: ClientBase, actor: Actor, input: { runId: string; label: LabelRow }) {
  const { label } = input;
  const changes = {
    run_id: input.runId,
    judge: label.judge,
    verdict: label.verdict,
    ...(label.score === null ? {} : { score: label.score }),
  };
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'eval.label.add',
    entity_type: 'eval.run_item',
    entity_id: label.run_item_id,
    changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'eval.label.added.v1',
      schema_version: 1,
      aggregate_type: 'eval_label',
      aggregate_id: label.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { ...changes, run_item_id: label.run_item_id, score: label.score },
    }),
  );
}

const inRubric = (rubric: Rubric, judge: LabelBody['judge']) => rubric.judges[judge] !== undefined;

export async function addLabel(
  tx: ClientBase,
  actor: Actor,
  input: { runId: string; itemId: string; body: LabelBody },
): Promise<LabelRefusal | { label: LabelRow }> {
  const run = await findRun(tx, actor.access, { id: input.runId, permission: LABEL });
  if (!run) return { status: 404 };
  const item = await itemOf(tx, input);
  if (!item) return { status: 404 };
  if (item.status !== 'done' && item.status !== 'failed')
    return { status: 409, code: 'ITEM_NOT_FINISHED' };
  const rubric = rubricSchema.safeParse(item.rubric);
  if (!rubric.success || !inRubric(rubric.data, input.body.judge))
    return { status: 422, code: 'JUDGE_NOT_IN_RUBRIC' };
  const { judge, verdict, score, note } = input.body;
  const { rows } = await tx.query<LabelRow>(
    `INSERT INTO eval.label (tenant_id, run_item_id, judge, verdict, score, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, run_item_id, judge, verdict, score, note, created_by, created_at`,
    [actor.access.tenantId, input.itemId, judge, verdict, score ?? null, note, actor.actorId],
  );
  const label = rows[0];
  if (!label) throw new Error('label not inserted');
  await record(tx, actor, { runId: input.runId, label });
  return { label };
}
