// Dead-letter drill (T-419, queue-backlog.md "DLQ") in the API container of `lavin-runbooks`: a real
// failure parked in `evnt.dead_letter`, the cause fixed, and — after the host ran
// `pnpm events:replay dead-letters cti-follow-up` — the work done once. Ids and statuses only.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type pg from 'pg';
import { waitFor } from './http.ts';
import { check, type StepResult } from './runbooks-check.ts';
import { env } from './runbooks-drills.ts';

/** An ended, unanswered inbound call and its `call.ended.v1`, as the CTI gateway writes them. */
async function endedCall(pool: pg.Pool, tenant: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pbx = await client.query<{ id: string }>(
      "INSERT INTO call.pbx_connection (tenant_id, name, host, port) VALUES ($1, 'drill', 'pbx.invalid', 5038) RETURNING id",
      [tenant],
    );
    const call = await client.query<{ id: string }>(
      `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number, callee_number,
                              started_at, ended_at, disposition, version)
       VALUES ($1, $2, $3, 'inbound', '+989121110001', '1000', now() - interval '1 minute', now(), 'missed', 2)
       RETURNING id`,
      [tenant, pbx.rows[0]?.id, randomUUID()],
    );
    const event = createEvent({
      tenant_id: tenant,
      event_type: 'call.ended.v1',
      schema_version: 1,
      aggregate_type: 'call',
      aggregate_id: call.rows[0]?.id ?? '',
      aggregate_version: 2,
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'cti-gateway' },
      payload: { connection_id: pbx.rows[0]?.id, disposition: 'missed' },
    });
    await writeOutbox(client, event);
    await client.query('COMMIT');
    return event.event_id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** The call while the tenant has no `callcenter` board: `cti-follow-up` fails for real and parks
 * the event in the DLQ (queue-backlog.md, "DLQ"). */
export async function failingEvent(pool: pg.Pool): Promise<StepResult> {
  const eventId = await endedCall(pool, env('LAVIN_TENANT_ID'));
  const dead = await waitFor(
    'the dead letter',
    async () => {
      const { rows } = await pool.query<{ error: string }>(
        "SELECT error FROM evnt.dead_letter WHERE consumer = 'cti-follow-up' AND event_id = $1",
        [eventId],
      );
      return rows[0];
    },
    300,
  );
  const detail = `event ${eventId}: ${dead.error.slice(0, 80)}`;
  return { checks: [check('queue-backlog', 'failing event parked in the DLQ', true, detail)] };
}

/** The runbook's step 2: fix the cause (the missing board) before the replay. */
export async function deadLetterFix(pool: pg.Pool): Promise<StepResult> {
  const tenant = env('LAVIN_TENANT_ID');
  const board = await pool.query<{ id: string }>(
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'callcenter', 'مرکز تماس') RETURNING id",
    [tenant],
  );
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'پیگیری', 0)",
    [board.rows[0]?.id],
  );
  return {
    checks: [
      check('queue-backlog', 'cause fixed: callcenter board created', true, 'board callcenter'),
    ],
  };
}

/** After `events:replay dead-letters cti-follow-up`: the callback card exists, the letter is marked. */
export async function deadLetterCheck(pool: pg.Pool): Promise<StepResult> {
  const card = await waitFor('the callback card', async () => {
    const { rows } = await pool.query<{ title: string; replayed: boolean }>(
      `SELECT t.title, d.replayed_at IS NOT NULL AS replayed
         FROM evnt.dead_letter d
         JOIN call.call c ON c.id = (d.envelope->>'aggregate_id')::uuid
         JOIN task.task t ON t.id::text = c.related_id AND c.related_type = 'task'
         JOIN task.board b ON b.id = t.board_id AND b.key = 'callcenter'
        WHERE d.consumer = 'cti-follow-up'`,
    );
    return rows[0];
  });
  const detail = `card «${card.title}», replayed_at ${card.replayed ? 'set' : 'missing'}`;
  return {
    checks: [
      check('queue-backlog', 'replayed event made the callback card', card.replayed, detail),
    ],
  };
}
