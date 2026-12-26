// Shapes of /admin/organization* (T-348) and the messages of its changes.
import type { MessageKey, Translate } from '@lavin/i18n';
import type { WeekStart } from '@lavin/ui';
import { problemKey } from '../../lib/problems.ts';

export interface Unit {
  id: string;
  name: string;
  parent_id: string | null;
  members: number;
}

export interface Team {
  id: string;
  name: string;
  business_unit_id: string;
  members: number;
}

export interface CalendarInput {
  name: string;
  /** null = the tenant's time zone. */
  time_zone: string | null;
  /** 0 = Sunday … 6 = Saturday. */
  work_week: number[];
  day_start: string;
  day_end: string;
  official_holidays: boolean;
  /** Local Gregorian dates `YYYY-MM-DD`; shown in Jalali. */
  holidays: string[];
}

export interface WorkCalendar extends CalendarInput {
  id: string;
  version: number;
}

export interface OrganizationView {
  business_units: Unit[];
  teams: Team[];
  calendars: WorkCalendar[];
  week_start: WeekStart;
  time_zone: string;
}

export interface Member {
  user_id: string;
  display_name: string;
  username: string;
  is_lead?: boolean;
}

export type MemberKind = 'unit' | 'team';
export type Done = { ok: true } | { ok: false; code: string };

export const NEW_CALENDAR: CalendarInput = {
  name: '',
  time_zone: null,
  work_week: [6, 0, 1, 2, 3],
  day_start: '08:00',
  day_end: '17:00',
  official_holidays: true,
  holidays: [],
};

export const WEEKDAY: readonly MessageKey[] = [
  'organization.weekday.0',
  'organization.weekday.1',
  'organization.weekday.2',
  'organization.weekday.3',
  'organization.weekday.4',
  'organization.weekday.5',
  'organization.weekday.6',
];

const FIRST_DAY: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/** The seven weekdays (0 = Sunday) in the tenant's order, from its first day of the week. */
export const weekOrder = (start: WeekStart) =>
  Array.from({ length: 7 }, (_, index) => (FIRST_DAY[start] + index) % 7);

const REFUSALS: Record<string, MessageKey> = {
  NAME_TAKEN: 'organization.error.nameTaken',
  CALENDAR_CHANGED: 'organization.error.changed',
  CALENDAR_NOT_FOUND: 'organization.error.notFound',
  UNIT_NOT_FOUND: 'organization.error.notFound',
  TEAM_NOT_FOUND: 'organization.error.notFound',
  USER_NOT_FOUND: 'organization.error.notFound',
  VALIDATION_FAILED: 'organization.error.invalid',
};

export const outcomeMessage = (outcome: Done, success: MessageKey, t: Translate) =>
  outcome.ok ? t(success) : t(problemKey(REFUSALS, { code: outcome.code }));
