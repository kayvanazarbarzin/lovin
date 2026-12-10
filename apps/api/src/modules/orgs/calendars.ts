// Work calendars (T-348): the SLA clock and first-response targets count working time on them
// (`modules/support/sla-due.ts` reads the row on every computation, so an edit applies to the next
// due time). Each edit is a new version (If-Match); the audit row keeps that version's values.
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { namedWrite, recordChange, refused, type Caller, type Refusal } from './record.ts';
import type { CalendarInput } from './structure-schema.ts';

const values = (input: CalendarInput) => [
  input.name,
  input.time_zone,
  input.work_week,
  input.day_start,
  input.day_end,
  input.official_holidays,
  input.holidays,
];

export function createCalendar(pool: Pool, caller: Caller, input: CalendarInput) {
  return namedWrite(() =>
    transaction(pool, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO orgs.work_calendar
           (tenant_id, name, time_zone, work_week, day_start, day_end, official_holidays, holidays)
         VALUES ($1, $2, $3, $4::smallint[], $5::time, $6::time, $7, $8::date[]) RETURNING id`,
        [caller.tenantId, ...values(input)],
      );
      const id = rows[0]?.id ?? '';
      await recordChange(tx, caller, {
        action: 'org.calendar.create',
        entity: { type: 'work_calendar', id },
        changes: { version: 1, ...input },
      });
      return { id, version: 1 };
    }),
  );
}

export function updateCalendar(
  pool: Pool,
  caller: Caller,
  input: { id: string; version: number; calendar: CalendarInput },
) {
  return namedWrite(() =>
    transaction(pool, async (tx) => {
      const { rows } = await tx.query<{ version: number }>(
        `UPDATE orgs.work_calendar
            SET name = $4, time_zone = $5, work_week = $6::smallint[], day_start = $7::time,
                day_end = $8::time, official_holidays = $9, holidays = $10::date[],
                version = version + 1
          WHERE tenant_id = $1 AND id = $2 AND version = $3 RETURNING version`,
        [caller.tenantId, input.id, input.version, ...values(input.calendar)],
      );
      const version = rows[0]?.version;
      if (version === undefined) return missing(pool, caller.tenantId, input.id);
      await recordChange(tx, caller, {
        action: 'org.calendar.update',
        entity: { type: 'work_calendar', id: input.id },
        version,
        changes: { version, ...input.calendar },
      });
      return { id: input.id, version };
    }),
  );
}

/** Not the tenant's calendar → 404; another edit came first → 412. */
async function missing(pool: Pool, tenantId: string, id: string): Promise<Refusal> {
  const { rowCount } = await pool.query(
    'SELECT 1 FROM orgs.work_calendar WHERE tenant_id = $1 AND id = $2',
    [tenantId, id],
  );
  return rowCount ? refused(412, 'CALENDAR_CHANGED') : refused(404, 'CALENDAR_NOT_FOUND');
}
