// Rubric versions (ADR-009 §1, PRD EVL-003, T-404): each save is the suite's next immutable rubric
// version, stored with every default filled in. Numbering is serialized by the suite row lock taken
// by the caller. Audit + `eval.rubric.changed.v1` in the same transaction. A version made from a
// judge calibration (T-409) names the labelled run of the same suite it came from.
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { Rubric } from '@lavin/eval-service';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './changes.ts';
import { findSuite, type SuiteRow } from './suites.ts';

export const MANAGE = 'eval.rubric.manage';

export interface RubricRow {
  id: string;
  suite_id: string;
  number: number;
  note: string;
  rubric: Rubric;
  calibration_run_id: string | null;
  created_by: string;
  created_at: Date;
}

const COLUMNS = 'id, suite_id, number, note, rubric, calibration_run_id, created_by, created_at';

export async function listRubrics(db: Queryable, suiteId: string) {
  const { rows } = await db.query<RubricRow>(
    `SELECT ${COLUMNS} FROM eval.rubric_version WHERE suite_id = $1 ORDER BY number DESC`,
    [suiteId],
  );
  return rows;
}

export async function readRubric(db: Queryable, input: { suiteId: string; number: number }) {
  const { rows } = await db.query<RubricRow>(
    `SELECT ${COLUMNS} FROM eval.rubric_version WHERE suite_id = $1 AND number = $2`,
    [input.suiteId, input.number],
  );
  return rows[0];
}

async function record(tx: ClientBase, actor: Actor, row: RubricRow) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: MANAGE,
    entity_type: 'eval.rubric_version',
    entity_id: row.id,
    changes: {
      version: row.number,
      ...(row.calibration_run_id ? { calibration_run_id: row.calibration_run_id } : {}),
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'eval.rubric.changed.v1',
      schema_version: 1,
      aggregate_type: 'eval_rubric_version',
      aggregate_id: row.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: {
        suite_id: row.suite_id,
        rubric_version_id: row.id,
        number: row.number,
        calibration_run_id: row.calibration_run_id,
      },
    }),
  );
}

/** Adds the next rubric version to a suite the caller read `FOR UPDATE`. */
export async function addRubric(
  tx: ClientBase,
  actor: Actor,
  input: { suite: SuiteRow; rubric: Rubric; note: string; calibrationRunId?: string | undefined },
) {
  const { rows } = await tx.query<RubricRow>(
    `INSERT INTO eval.rubric_version
       (tenant_id, suite_id, number, rubric, note, calibration_run_id, created_by)
     SELECT $1, $2, coalesce(max(number), 0) + 1, $3, $4, $5, $6
       FROM eval.rubric_version WHERE suite_id = $2
     RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      input.suite.id,
      JSON.stringify(input.rubric),
      input.note,
      input.calibrationRunId ?? null,
      actor.actorId,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('rubric version not inserted');
  await record(tx, actor, row);
  return row;
}

/** A calibration source must be a run of the same suite that people have labelled. */
async function isCalibration(tx: ClientBase, input: { runId: string; suiteId: string }) {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM eval.run r
      WHERE r.id = $1 AND r.suite_id = $2
        AND EXISTS (SELECT 1 FROM eval.run_item i JOIN eval.label l ON l.run_item_id = i.id
                     WHERE i.run_id = r.id)`,
    [input.runId, input.suiteId],
  );
  return rowCount === 1;
}

/** Locks the suite the caller may manage and saves its next rubric version; undefined → 404. */
export async function saveRubric(
  tx: ClientBase,
  actor: Actor,
  input: { suiteId: string; rubric: Rubric; note: string; calibrationRunId?: string | undefined },
) {
  const suite = await findSuite(tx, actor.access, {
    id: input.suiteId,
    permission: MANAGE,
    lock: true,
  });
  if (!suite) return undefined;
  const { calibrationRunId } = input;
  if (
    calibrationRunId &&
    !(await isCalibration(tx, { runId: calibrationRunId, suiteId: suite.id }))
  )
    return { status: 422, code: 'UNKNOWN_CALIBRATION' } as const;
  return { rubric: await addRubric(tx, actor, { ...input, suite }) };
}
