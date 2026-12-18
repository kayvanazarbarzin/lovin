// Test support (T-560): the test PBX's caller (SIPp, 09121234567) as a customer of a tenant, matched
// by number, with an open case; another customer's open case; and the missed-call board, for the
// bot's data tools. Rows of the call the bot talked on are found by its channel id (linkedid).
import type pg from 'pg';

export const CALLER = '+989121234567';
export const CONTACTS = { caller: 'crm-caller', other: 'crm-other' };

/** A case number as the caller hears it. */
export const spoken = (value: number) => value.toLocaleString('fa-IR', { useGrouping: false });

async function ticket(pool: pg.Pool, tenantId: string, contact: string) {
  const { rows } = await pool.query<{ number: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, crm_contact_id, status)
     VALUES ($1, 'پرونده', 'phone', $2, 'investigating') RETURNING number`,
    [tenantId, contact],
  );
  return Number(rows[0]?.number);
}

export async function seedCustomer(pool: pg.Pool, tenantId: string) {
  await pool.query(
    `INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type, identity_value, confidence,
       verification, linked_by) VALUES ($1, $2, 'phone', $3, 1, 'agent_confirmed', 'test')`,
    [tenantId, CONTACTS.caller, CALLER],
  );
  const own = await ticket(pool, tenantId, CONTACTS.caller);
  const other = await ticket(pool, tenantId, CONTACTS.other);
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'callcenter', 'مرکز تماس') RETURNING id",
    [tenantId],
  );
  await pool.query("INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 1)", [
    rows[0]?.id,
  ]);
  return { own, other };
}

/** What the bot's tools made for the call on that channel, and the audit rows of its tool calls
 * (the hand-off's own row aside). */
export async function madeFor(pool: pg.Pool, input: { tenantId: string; channel: string }) {
  const call = `(SELECT id FROM call.call WHERE tenant_id = $1 AND linkedid = $2)`;
  const values = [input.tenantId, input.channel];
  const cases = await pool.query<{ number: string; crm_contact_id: string; title: string }>(
    `SELECT number, crm_contact_id, title FROM care.ticket WHERE source_ref = ${call}::text`,
    values,
  );
  const tasks = await pool.query<{ related_id: string; description: string }>(
    `SELECT t.related_id, t.description FROM task.task t
      WHERE t.tenant_id = $1 AND t.id::text = (SELECT related_id FROM call.call WHERE id = ${call})`,
    values,
  );
  const audit = await pool.query<{ action: string }>(
    `SELECT action FROM logs.audit_event WHERE tenant_id = $1 AND actor_id = 'lavin-voice-bot'
        AND outcome = 'success' AND action <> 'cti.call.transfer' AND (entity_id = ${call}::text OR entity_id IN
          (SELECT id::text FROM care.ticket WHERE source_ref = ${call}::text
           UNION SELECT related_id FROM call.call WHERE id = ${call}))
      ORDER BY seq`,
    values,
  );
  return { cases: cases.rows, tasks: tasks.rows, audit: audit.rows.map(({ action }) => action) };
}

/** The bot's tool calls in a tenant that did not succeed. */
export const refusals = async (pool: pg.Pool, tenantId: string) =>
  (
    await pool.query<{ action: string; outcome: string }>(
      `SELECT action, outcome FROM logs.audit_event WHERE tenant_id = $1 AND actor_id = 'lavin-voice-bot'
          AND outcome <> 'success' AND action <> 'cti.call.transfer' ORDER BY seq`,
      [tenantId],
    )
  ).rows;
