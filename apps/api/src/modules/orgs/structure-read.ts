// What /admin/organization shows (T-348): the unit tree, teams, calendars, the tenant's week start
// and time zone, and the members of one unit or team.
import { activeValues } from '@lavin/settings';
import type { Pool } from 'pg';
import { WEEK_STARTS, type WeekStart } from './structure-schema.ts';

export const WEEK_START = 'org.week_start';

const CALENDARS = `
  SELECT id, version, name, time_zone, work_week::int[] AS work_week,
         to_char(day_start, 'HH24:MI') AS day_start, to_char(day_end, 'HH24:MI') AS day_end,
         official_holidays, holidays::text[] AS holidays
    FROM orgs.work_calendar WHERE tenant_id = $1 ORDER BY name, id`;

/** The tenant's `org.week_start`, Saturday unless set. */
export async function weekStart(pool: Pool, tenantId: string): Promise<WeekStart> {
  const value = (await activeValues(pool, tenantId, 'prod', [WEEK_START])).get(WEEK_START)?.value;
  return (WEEK_STARTS as readonly unknown[]).includes(value) ? (value as WeekStart) : 'saturday';
}

export async function organizationView(pool: Pool, tenantId: string) {
  const [units, teams, calendars, tenant, start] = await Promise.all([
    pool.query(
      `SELECT u.id, u.name, u.parent_id,
              (SELECT count(*) FROM orgs.user_profile p
                WHERE p.tenant_id = u.tenant_id AND p.business_unit_id = u.id)::int AS members
         FROM orgs.business_unit u WHERE u.tenant_id = $1 ORDER BY u.name, u.id`,
      [tenantId],
    ),
    pool.query(
      `SELECT t.id, t.name, t.business_unit_id,
              (SELECT count(*) FROM orgs.team_member m WHERE m.team_id = t.id)::int AS members
         FROM orgs.team t WHERE t.tenant_id = $1 ORDER BY t.name, t.id`,
      [tenantId],
    ),
    pool.query(CALENDARS, [tenantId]),
    pool.query<{ timezone: string }>('SELECT timezone FROM orgs.tenant WHERE id = $1', [tenantId]),
    weekStart(pool, tenantId),
  ]);
  return {
    business_units: units.rows,
    teams: teams.rows,
    calendars: calendars.rows,
    week_start: start,
    time_zone: tenant.rows[0]?.timezone ?? 'Asia/Tehran',
  };
}

/** Left joins give one row without a profile for an empty unit or team. */
const withUser = <T extends { user_id: string | null }>(row: T): row is T & { user_id: string } =>
  row.user_id !== null;

/** Profiles whose home unit is this one; null when the unit is not the tenant's. */
export async function unitMembers(pool: Pool, tenantId: string, unitId: string) {
  const { rows } = await pool.query<{
    user_id: string | null;
    display_name: string;
    username: string;
  }>(
    `SELECT p.id AS user_id, p.display_name, p.username
       FROM orgs.business_unit u
       LEFT JOIN orgs.user_profile p ON p.tenant_id = u.tenant_id AND p.business_unit_id = u.id
      WHERE u.tenant_id = $1 AND u.id = $2
      ORDER BY p.display_name, p.id LIMIT 1000`,
    [tenantId, unitId],
  );
  if (rows.length === 0) return null;
  return { members: rows.filter(withUser) };
}

/** The team's members (leads first); null when the team is not the tenant's. */
export async function teamMembers(pool: Pool, tenantId: string, teamId: string) {
  const { rows } = await pool.query<{
    user_id: string | null;
    display_name: string;
    username: string;
    is_lead: boolean;
  }>(
    `SELECT p.id AS user_id, p.display_name, p.username, coalesce(m.is_lead, false) AS is_lead
       FROM orgs.team t
       LEFT JOIN orgs.team_member m ON m.team_id = t.id
       LEFT JOIN orgs.user_profile p ON p.id = m.user_id AND p.tenant_id = t.tenant_id
      WHERE t.tenant_id = $1 AND t.id = $2
      ORDER BY m.is_lead DESC NULLS LAST, p.display_name, p.id LIMIT 1000`,
    [tenantId, teamId],
  );
  if (rows.length === 0) return null;
  return { members: rows.filter(withUser) };
}
