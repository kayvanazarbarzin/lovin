// Rubric versions (ADR-009 §1, PRD EVL-003, T-404): each save is the suite's next immutable rubric
// version, stored with every default filled in. Numbering is serialized by the suite row lock taken
// by the caller. Audit + `eval.rubric.changed.v1` in the same transaction.
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { Rubric } from '@lavin/eval-service';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './changes.ts';
import type { SuiteRow } from './suites.ts';

export const MANAGE = 'eval.rubric.manage';

export interface RubricRow {
  id: string;
  suite_id: string;
  number: number;
  note: string;
  rubric: Rubric;
  created_by: string;
  created_at: Date;
}

const COLUMNS = 'id, suite_id, number, note, rubric, created_by, created_at';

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
    changes: { version: row.number },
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
      payload: { suite_id: row.suite_id, rubric_version_id: row.id, number: row.number },
    }),
  );
}

/** Adds the next rubric version to a suite the caller read `FOR UPDATE`. */
export async function addRubric(
  tx: ClientBase,
  actor: Actor,
  input: { suite: SuiteRow; rubric: Rubric; note: string },
) {
  const { rows } = await tx.query<RubricRow>(
    `INSERT INTO eval.rubric_version (tenant_id, suite_id, number, rubric, note, created_by)
     SELECT $1, $2, coalesce(max(number), 0) + 1, $3, $4, $5
       FROM eval.rubric_version WHERE suite_id = $2
     RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      input.suite.id,
      JSON.stringify(input.rubric),
      input.note,
      actor.actorId,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('rubric version not inserted');
  await record(tx, actor, row);
  return row;
}
