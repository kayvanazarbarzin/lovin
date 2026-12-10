// @integration — T-348 organization structure on a migrated DB with the real permission matrix:
// units, teams, members and work calendars under /admin/organization. A calendar edit moves the
// next SLA due time; adding a team manager to a team widens what their team-scoped
// `iam.user.read` shows; each permission is denied to the roles without it and another tenant
// finds none of our ids. GET /me carries `org.week_start`.
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantDueAt } from './modules/support/sla-due.ts';
import { startOrganizationHarness } from './test-support/organization.ts';

disableRyukOnWindows();
let h: Awaited<ReturnType<typeof startOrganizationHarness>>;

beforeAll(async () => {
  h = await startOrganizationHarness();
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const org = (who: TestPerson, method: Method, path: string, payload?: object) =>
  h.call(who, method, `/admin/organization${path}`, payload);
const idOf = async (response: Promise<{ json: <T>() => T }>) =>
  (await response).json<{ id: string }>().id;

const CALENDAR = {
  name: 'تقویم ستاد',
  time_zone: null,
  work_week: [6, 0, 1, 2, 3],
  day_start: '08:00',
  day_end: '17:00',
  official_holidays: true,
  holidays: [],
};

async function structure() {
  const unit = await org(h.people.systemAdmin, 'POST', '/business-units', { name: 'فروش' });
  expect(unit.statusCode).toBe(201);
  const unitId = unit.json<{ id: string }>().id;
  const team = (name: string) =>
    org(h.people.systemAdmin, 'POST', '/teams', { business_unit_id: unitId, name });
  return { unitId, north: await idOf(team('شمال')), south: await idOf(team('جنوب')), team };
}

const visibleTo = async (who: TestPerson, user: TestPerson) => {
  const response = await h.call(who, 'GET', `/admin/users?limit=100&ids=${user.id}`);
  expect(response.statusCode).toBe(200);
  return response.json<{ items: { id: string }[] }>().items.some((item) => item.id === user.id);
};

describe('T-348 organization structure', () => {
  it('builds units and teams; members change scope filters at once', async () => {
    const { people } = h;
    const { unitId, north, south, team } = await structure();
    expect((await team('شمال')).json()).toMatchObject({ status: 409, code: 'NAME_TAKEN' });
    const renamed = await org(people.systemAdmin, 'PATCH', `/teams/${south}`, { name: 'مرکز' });
    expect(renamed.statusCode).toBe(200);
    const member = (id: string, who: TestPerson, isLead: boolean) =>
      org(people.securityAdmin, 'PUT', `/teams/${id}/members/${who.id}`, { is_lead: isLead });
    expect((await member(north, people.manager, true)).statusCode).toBe(204);
    expect((await member(south, people.salesAgent, false)).statusCode).toBe(204);
    expect(await visibleTo(people.manager, people.salesAgent)).toBe(false);
    expect((await member(south, people.manager, false)).statusCode).toBe(204);
    expect(await visibleTo(people.manager, people.salesAgent)).toBe(true);
    const listed = await org(people.securityAdmin, 'GET', `/teams/${south}/members`);
    const ids = listed.json<{ members: { user_id: string }[] }>().members.map((row) => row.user_id);
    expect(ids.sort()).toEqual([people.salesAgent.id, people.manager.id].sort());
    const left = await org(
      people.securityAdmin,
      'DELETE',
      `/teams/${south}/members/${people.manager.id}`,
    );
    expect(left.statusCode).toBe(204);
    expect(await visibleTo(people.manager, people.salesAgent)).toBe(false);
    const homeUrl = `/business-units/${unitId}/members/${people.salesAgent.id}`;
    expect((await org(people.securityAdmin, 'PUT', homeUrl)).statusCode).toBe(204);
    const home = await org(people.superAdmin, 'GET', `/business-units/${unitId}/members`);
    expect(home.json()).toEqual({
      members: [expect.objectContaining({ user_id: people.salesAgent.id })],
    });
    // The admins' changes; the identity sync of each first request is about the caller itself.
    const events = await h.pool.query(
      `SELECT event_type, count(*)::int AS n FROM evnt.outbox
        WHERE tenant_id = $1 AND actor->>'id' = ANY($2::text[]) AND aggregate_id::text <> actor->>'id'
        GROUP BY 1 ORDER BY 1`,
      [h.tenant, [people.systemAdmin.id, people.securityAdmin.id]],
    );
    expect(events.rows).toEqual([
      { event_type: 'authz.changed.v1', n: 5 },
      { event_type: 'org.changed.v1', n: 4 },
    ]);
    const view = await org(people.securityAdmin, 'GET', '');
    const teams = view.json<{ teams: { id: string; members: number }[] }>().teams;
    expect(teams.find((row) => row.id === north)?.members).toBe(1);
  });

  it('moves the next SLA due time when the calendar changes (If-Match versions)', async () => {
    const admin = h.people.systemAdmin;
    const created = await org(admin, 'POST', '/calendars', CALENDAR);
    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ id: string; version: number }>();
    // Wednesday 16:00 Tehran + 2 working hours: Thursday and Friday are off → Saturday 09:00.
    const start = new Date('2026-12-16T12:30:00Z');
    const due = async () =>
      (await tenantDueAt(h.pool, { tenantId: h.tenant, start, duration: 'PT2H' })).toISOString();
    expect(await due()).toBe('2026-12-19T05:30:00.000Z');
    const thursday = { ...CALENDAR, work_week: [6, 0, 1, 2, 3, 4] };
    const stale = await h.putCalendar(admin, id, thursday, 7);
    expect(stale.json()).toMatchObject({ status: 412, code: 'CALENDAR_CHANGED' });
    expect((await h.putCalendar(admin, id, thursday, 1)).json()).toEqual({ id, version: 2 });
    expect(await due()).toBe('2026-12-17T05:30:00.000Z');
    const late = { ...CALENDAR, day_start: '18:00' };
    expect((await h.putCalendar(admin, id, late, 2)).statusCode).toBe(400);
    const mars = { ...CALENDAR, name: 'دیگر', time_zone: 'Mars/Base' };
    expect((await org(admin, 'POST', '/calendars', mars)).statusCode).toBe(400);
    const audit = await h.pool.query(
      `SELECT changes->'work_week' AS work_week, changes->'version' AS version
         FROM logs.audit_event WHERE action = 'org.calendar.update' AND entity_id = $1`,
      [id],
    );
    expect(audit.rows).toEqual([{ work_week: [0, 1, 2, 3, 4, 6], version: 2 }]);
  });

  it('gives /me the tenant week start', async () => {
    const me = async () =>
      (await h.call(h.people.salesAgent, 'GET', '/me')).json<{ week_start: string }>().week_start;
    expect(await me()).toBe('saturday');
    await h.setWeekStart('sunday');
    expect(await me()).toBe('sunday');
  });

  it('denies each permission to roles without a tenant-wide grant and hides our ids', async () => {
    const { people, foreignAdmin } = h;
    const view = (await org(people.superAdmin, 'GET', '')).json<
      Record<'business_units' | 'teams' | 'calendars', { id: string }[]>
    >();
    const [unit, team, calendar] = [view.business_units, view.teams, view.calendars].map(
      (rows) => rows[0]?.id ?? '',
    );
    for (const who of [people.salesAgent, people.manager, people.outsider])
      expect((await org(who, 'GET', '')).statusCode).toBe(403);
    const outsider = people.outsider.id;
    const denied = [
      org(people.securityAdmin, 'POST', '/business-units', { name: 'نو' }),
      h.putCalendar(people.securityAdmin, calendar ?? '', CALENDAR, 2),
      org(people.systemAdmin, 'PUT', `/teams/${team}/members/${outsider}`, { is_lead: false }),
      org(people.systemAdmin, 'PUT', `/business-units/${unit}/members/${outsider}`),
    ];
    expect((await Promise.all(denied)).map((response) => response.statusCode)).toEqual([
      403, 403, 403, 403,
    ]);
    const hidden = [
      org(foreignAdmin, 'PATCH', `/business-units/${unit}`, { name: 'x' }),
      org(foreignAdmin, 'GET', `/teams/${team}/members`),
      org(foreignAdmin, 'PUT', `/teams/${team}/members/${outsider}`, { is_lead: false }),
      h.putCalendar(foreignAdmin, calendar ?? '', CALENDAR, 2),
      org(foreignAdmin, 'POST', '/teams', { business_unit_id: unit, name: 'x' }),
    ];
    expect((await Promise.all(hidden)).map((response) => response.statusCode)).toEqual([
      404, 404, 404, 404, 404,
    ]);
    const stranger = `/teams/${team}/members/${foreignAdmin.id}`;
    const crossed = await org(people.superAdmin, 'PUT', stranger, { is_lead: false });
    expect(crossed.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    const audited = await h.pool.query(
      `SELECT count(*)::int AS n FROM logs.audit_event WHERE tenant_id = $1 AND outcome = 'denied'`,
      [h.tenant],
    );
    expect(audited.rows[0]?.n).toBeGreaterThanOrEqual(7);
  });
});
