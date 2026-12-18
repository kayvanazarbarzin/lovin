// Projects Flowable user tasks onto kanban boards (ADR-002 §3, kind = 'bpm'). Runs as an
// inbox-deduplicated consumer (`handleOnce`/`consume`), so a redelivered engine event inserts
// nothing; `flowable_task_id` is unique as a second guard. Team, business unit and related record
// come from the process variables the listener copied into the event (lavinTeamId/BusinessUnitId/
// RelatedType/RelatedId); without a team the card belongs to the board's owner team, like system
// cards. A user task assigned to a Lavin user id (e.g. the content rework task) keeps that assignee.
// The task pins its user-task form (T-115) from the active `bpm.task_forms` version.
// T-562: an engine task that ended without a move on its board (`bpm.task.cancelled.v1`: instance
// cancelled, interrupting timer; `bpm.task.completed.v1` by a module, not by the board) closes its
// card if it is still undecided (its column has no outcome): `ended_at`/`end_reason`, `task.ended.v1`.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { activeVersion, TASK_FORMS_KEY, taskFormKey, taskFormsSchema } from '@lavin/settings';
import type { ClientBase } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const uuid = (value: unknown) => {
  const found = text(value);
  return found && UUID.test(found) ? found : null;
};

async function firstColumn(tx: ClientBase, tenantId: string, boardKey: string) {
  const { rows } = await tx.query<{
    board_id: string;
    column_id: string;
    owner_team: string | null;
  }>(
    `SELECT b.id AS board_id, c.id AS column_id, b.owner_team FROM task.board b
       JOIN task.board_column c ON c.board_id = b.id
      WHERE b.tenant_id = $1 AND b.key = $2 ORDER BY c.position LIMIT 1`,
    [tenantId, boardKey],
  );
  return rows[0];
}

/** The form of `<processKey>:<taskKey>` in the active setting, or null. */
async function formOf(
  tx: ClientBase,
  tenantId: string,
  processKey: string,
  taskKey: string | null,
) {
  if (!taskKey) return null;
  const active = await activeVersion(tx, {
    key: TASK_FORMS_KEY,
    tenant: tenantId,
    environment: 'prod',
  });
  const forms = active ? taskFormsSchema.parse(active.value).forms : {};
  return forms[taskFormKey(processKey, taskKey)] ?? null;
}

async function insertTask(
  tx: ClientBase,
  event: EventEnvelope,
  place: { board_id: string; column_id: string; owner_team: string | null; processKey: string },
) {
  const payload = event.payload;
  const taskKey = text(payload['task_key']);
  const form = await formOf(tx, event.tenant_id, place.processKey, taskKey);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, flowable_task_id, process_instance_id, title,
       team_id, related_type, related_id, task_key, form_schema, business_unit_id, assignee_id)
     VALUES ($1, $2, $3, 'bpm', $4, $5, $6, $7, $8, $9, $10, $11,
       (SELECT id FROM orgs.business_unit WHERE id = $12 AND tenant_id = $1),
       (SELECT id FROM orgs.user_profile WHERE id = $13 AND tenant_id = $1)) ON CONFLICT (flowable_task_id) DO NOTHING RETURNING id`,
    [
      event.tenant_id,
      place.board_id,
      place.column_id,
      text(payload['task_id']),
      text(payload['process_instance_id']),
      text(payload['task_name']) ?? 'Task',
      uuid(payload['team_id']) ?? place.owner_team,
      text(payload['related_type']),
      text(payload['related_id']),
      taskKey,
      form ? JSON.stringify(form) : null,
      uuid(payload['business_unit_id']),
      uuid(payload['assignee_id']),
    ],
  );
  return rows[0]?.id;
}

const ENDED: Record<string, 'completed' | 'cancelled'> = {
  'bpm.task.completed.v1': 'completed',
  'bpm.task.cancelled.v1': 'cancelled',
};

/** The open card of an engine task, locked, unless a board move decided it. */
async function undecidedCard(tx: ClientBase, tenantId: string, flowableTaskId: string | null) {
  const { rows } = await tx.query<{
    id: string;
    board_id: string;
    column_id: string;
    title: string;
    version: number;
  }>(
    `SELECT id, board_id, column_id, title, version::int AS version FROM task.task
      WHERE tenant_id = $1 AND flowable_task_id = $2 AND ended_at IS NULL FOR UPDATE`,
    [tenantId, flowableTaskId],
  );
  const card = rows[0];
  if (!card) return null;
  // Read after the lock: a board move that completed this task has committed its column by now.
  const { rows: columns } = await tx.query<{ outcome: string | null }>(
    'SELECT bpm_outcome AS outcome FROM task.board_column WHERE id = $1',
    [card.column_id],
  );
  return columns[0]?.outcome ? null : card;
}

async function endCard(tx: ClientBase, event: EventEnvelope, reason: 'completed' | 'cancelled') {
  const card = await undecidedCard(tx, event.tenant_id, text(event.payload['task_id']));
  if (!card) return;
  await tx.query(
    `UPDATE task.task SET ended_at = $2, end_reason = $3, version = version + 1, updated_at = now()
      WHERE id = $1`,
    [card.id, event.occurred_at, reason],
  );
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: event.tenant_id,
      event_type: 'task.ended.v1',
      schema_version: 1,
      aggregate_type: 'task',
      aggregate_id: card.id,
      aggregate_version: card.version + 1,
      correlation_id: event.correlation_id,
      causation_id: event.event_id,
      actor: { type: 'service', id: 'task-projector' },
      payload: { board_id: card.board_id, column_id: card.column_id, title: card.title, reason },
    }),
  );
}

/** `boards` maps a BPMN process key to the board key its user tasks appear on. */
export function taskProjector(boards: Record<string, string>): EventHandler {
  return async (event, tx) => {
    const ended = ENDED[event.event_type];
    if (ended) return endCard(tx, event, ended);
    if (event.event_type !== 'bpm.task.created.v1') return;
    const processKey = (text(event.payload['process_definition_id']) ?? '').split(':')[0] ?? '';
    const boardKey = boards[processKey];
    if (!boardKey) return;
    const place = await firstColumn(tx, event.tenant_id, boardKey);
    if (!place) return;
    const id = await insertTask(tx, event, { ...place, processKey });
    if (!id) return;
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: event.tenant_id,
        event_type: 'task.created.v1',
        schema_version: 1,
        aggregate_type: 'task',
        aggregate_id: id,
        aggregate_version: 1,
        correlation_id: event.correlation_id,
        causation_id: event.event_id,
        actor: { type: 'service', id: 'task-projector' },
        payload: {
          board_id: place.board_id,
          column_id: place.column_id,
          title: text(event.payload['task_name']),
        },
      }),
    );
  };
}
