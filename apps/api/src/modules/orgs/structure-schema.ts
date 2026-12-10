// Contract of /admin/organization* (T-348): business units, teams, their members and work
// calendars. Names are normalized Persian text; times are wall times of the calendar's zone;
// holidays are local dates (Gregorian `YYYY-MM-DD`; the UI shows them in Jalali).
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

export const WEEK_STARTS = ['saturday', 'sunday', 'monday'] as const;
export type WeekStart = (typeof WEEK_STARTS)[number];

const id = z.guid();
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .transform((value) => normalizePersian(value));
const WALL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;

function knownZone(zone: string) {
  if (!ZONE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const idParams = z.object({ id });
export const memberParams = z.object({ id, userId: id });
export const unitInput = z.strictObject({ name, parent_id: id.nullable().default(null) });
export const renameInput = z.strictObject({ name });
export const teamInput = z.strictObject({ business_unit_id: id, name });
export const leadInput = z.strictObject({ is_lead: z.boolean() });
export const created = z.object({ id });

export const calendarInput = z
  .strictObject({
    name,
    /** null = the tenant's time zone. */
    time_zone: z.string().max(64).refine(knownZone, 'unknown IANA time zone').nullable(),
    /** 0 = Sunday … 6 = Saturday. */
    work_week: z
      .array(z.int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'repeated day')
      .transform((days) => [...days].sort((left, right) => left - right)),
    day_start: z.string().regex(WALL_TIME),
    day_end: z.string().regex(WALL_TIME),
    official_holidays: z.boolean(),
    holidays: z
      .array(z.iso.date())
      .max(366)
      .transform((days) => [...new Set(days)].sort()),
  })
  .refine((calendar) => calendar.day_start < calendar.day_end, {
    message: 'day_end must be after day_start',
    path: ['day_end'],
  });
export type CalendarInput = z.infer<typeof calendarInput>;

export const calendarView = z.object({
  id,
  version: z.int(),
  name: z.string(),
  time_zone: z.string().nullable(),
  work_week: z.array(z.int()),
  day_start: z.string(),
  day_end: z.string(),
  official_holidays: z.boolean(),
  holidays: z.array(z.string()),
});
export const calendarSaved = z.object({ id, version: z.int() });

export const organizationView = z.object({
  business_units: z.array(
    z.object({ id, name: z.string(), parent_id: id.nullable(), members: z.int() }),
  ),
  teams: z.array(z.object({ id, name: z.string(), business_unit_id: id, members: z.int() })),
  calendars: z.array(calendarView),
  /** Setting `org.week_start` (changed on /admin/settings). */
  week_start: z.enum(WEEK_STARTS),
  /** The tenant's time zone, used by a calendar without its own. */
  time_zone: z.string(),
});

const member = z.object({ user_id: id, display_name: z.string(), username: z.string() });
export const unitMembers = z.object({ members: z.array(member) });
export const teamMembers = z.object({ members: z.array(member.extend({ is_lead: z.boolean() })) });
