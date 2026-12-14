// The `sla.due` service task (BPM-COMPLAINT-01, T-121): the `complaint-severity` decision gives
// `slaDuration` in working time; this turns it into the instant `slaDueAt` the SLA timer waits for.
// Calendar: the case's SLA policy calendar, else the tenant's first calendar by name, else the
// default (Saturday–Wednesday 08:00–17:00); time zone from the calendar, else the tenant (T-348).
// The clock starts when the case was opened, so a late or retried job still gives the same due
// instant. For a case the instant is also kept on it (`care.ticket.sla_due_at`, T-550), so the case
// page shows it; a retry writes the same value again.
import type { ClientBase, Pool } from 'pg';
import { businessDueAt, DEFAULT_CALENDAR, type WorkCalendar } from './sla.ts';

interface CalendarRow {
  timezone: string;
  work_week: number[] | null;
  day_start: string | null;
  day_end: string | null;
  holidays: string[] | null;
  official_holidays: boolean | null;
  opened_at: Date | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function calendarOf(db: Pool | ClientBase, tenantId: string, caseId: string | null) {
  const { rows } = await db.query<CalendarRow>(
    `SELECT coalesce(c.time_zone, t.timezone) AS timezone, c.work_week, c.day_start::text, c.day_end::text, c.holidays::text[],
            c.official_holidays, k.created_at AS opened_at
       FROM orgs.tenant t
       LEFT JOIN care.ticket k ON k.id = $2::uuid AND k.tenant_id = t.id
       LEFT JOIN care.sla_policy p ON p.id = k.sla_policy_id AND p.tenant_id = t.id
       LEFT JOIN LATERAL (
         SELECT w.* FROM orgs.work_calendar w WHERE w.tenant_id = t.id
          ORDER BY (w.id = p.calendar_id) IS TRUE DESC, w.name, w.id LIMIT 1) c ON true
      WHERE t.id = $1`,
    [tenantId, caseId],
  );
  const row = rows[0];
  if (!row) throw new Error(`tenant ${tenantId} not found`);
  const calendar: WorkCalendar = row.work_week
    ? {
        timeZone: row.timezone,
        workWeek: row.work_week,
        dayStart: row.day_start ?? DEFAULT_CALENDAR.dayStart,
        dayEnd: row.day_end ?? DEFAULT_CALENDAR.dayEnd,
        holidays: row.holidays ?? [],
        officialHolidays: row.official_holidays ?? true,
      }
    : { ...DEFAULT_CALENDAR, timeZone: row.timezone };
  return { calendar, openedAt: row.opened_at };
}

/** `start` + `duration` in the tenant's working time (first calendar by name, else the default). */
export async function tenantDueAt(
  db: Pool | ClientBase,
  input: { tenantId: string; start: Date; duration: string },
): Promise<Date> {
  const { calendar } = await calendarOf(db, input.tenantId, null);
  return businessDueAt(input.start, input.duration, calendar);
}

/** Handler of the `sla.due` external-worker topic: `{ slaDuration }` → `{ slaDueAt }` (ISO UTC). */
export function slaDueHandler(input: { db: Pool; tenantId: string }) {
  return async (job: { variables: Record<string, unknown> }) => {
    const duration = job.variables['slaDuration'];
    if (typeof duration !== 'string') throw new Error('process variable slaDuration is missing');
    const related = job.variables['lavinRelatedId'];
    const caseId =
      job.variables['lavinRelatedType'] === 'case' &&
      typeof related === 'string' &&
      UUID.test(related)
        ? related
        : null;
    const { calendar, openedAt } = await calendarOf(input.db, input.tenantId, caseId);
    const due = businessDueAt(openedAt ?? new Date(), duration, calendar);
    if (caseId)
      await input.db.query(
        'UPDATE care.ticket SET sla_due_at = $3 WHERE id = $1 AND tenant_id = $2',
        [caseId, input.tenantId, due],
      );
    return { slaDueAt: due.toISOString() };
  };
}
