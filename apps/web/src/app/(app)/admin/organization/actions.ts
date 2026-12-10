'use server';
// BFF actions of /admin/organization (T-348): units, teams, members and work calendars. The API
// checks the grant, the tenant, names, zones and versions; these only shape the input.
import { revalidatePath } from 'next/cache';
import type { CalendarInput, Done, MemberKind } from '../../../../features/organization/model.ts';
import { callApi, post, UUID } from '../../../../lib/api-call.ts';

const BASE = '/admin/organization';
const PATH: Record<MemberKind, string> = { unit: 'business-units', team: 'teams' };
/** The web page of a unit's or team's members. */
const PAGE: Record<MemberKind, string> = { unit: 'units', team: 'teams' };
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;
const WALL_TIME = /^\d{2}:\d{2}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const validName = (name: unknown): name is string =>
  typeof name === 'string' && name.trim().length > 0 && name.length <= 100;
const validKind = (kind: unknown): kind is MemberKind => kind === 'unit' || kind === 'team';

const json = (method: string, body: unknown, headers: Record<string, string> = {}) => ({
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

async function send(path: string, init: RequestInit, page = BASE): Promise<Done> {
  const outcome = await callApi<unknown>(`${BASE}${path}`, init);
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(page);
  return { ok: true };
}

export async function createUnit(name: string, parentId: string | null): Promise<Done> {
  if (!validName(name) || (parentId !== null && !UUID.test(parentId))) return invalid;
  return send('/business-units', post({ name: name.trim(), parent_id: parentId }));
}

export async function createTeam(unitId: string, name: string): Promise<Done> {
  if (!UUID.test(unitId) || !validName(name)) return invalid;
  return send('/teams', post({ business_unit_id: unitId, name: name.trim() }));
}

export async function renameNode(kind: MemberKind, id: string, name: string): Promise<Done> {
  if (!validKind(kind) || !UUID.test(id) || !validName(name)) return invalid;
  return send(`/${PATH[kind]}/${id}`, json('PATCH', { name: name.trim() }));
}

/** Adds a member (a team member may lead); for a unit this sets the user's home unit. */
export async function setMember(
  kind: MemberKind,
  id: string,
  member: { userId: string; isLead: boolean },
): Promise<Done> {
  if (!validKind(kind) || !UUID.test(id) || !UUID.test(member?.userId)) return invalid;
  const url = `/${PATH[kind]}/${id}/members/${member.userId}`;
  const init =
    kind === 'team' ? json('PUT', { is_lead: member.isLead === true }) : { method: 'PUT' };
  return send(url, init, `${BASE}/${PAGE[kind]}/${id}`);
}

export async function removeMember(kind: MemberKind, id: string, userId: string): Promise<Done> {
  if (!validKind(kind) || !UUID.test(id) || !UUID.test(userId)) return invalid;
  const page = `${BASE}/${PAGE[kind]}/${id}`;
  return send(`/${PATH[kind]}/${id}/members/${userId}`, { method: 'DELETE' }, page);
}

function validCalendar(input: CalendarInput) {
  return (
    validName(input?.name) &&
    (input.time_zone === null ||
      (typeof input.time_zone === 'string' && input.time_zone.length <= 64)) &&
    Array.isArray(input.work_week) &&
    input.work_week.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) &&
    WALL_TIME.test(input.day_start) &&
    WALL_TIME.test(input.day_end) &&
    typeof input.official_holidays === 'boolean' &&
    Array.isArray(input.holidays) &&
    input.holidays.length <= 366 &&
    input.holidays.every((day) => typeof day === 'string' && DAY.test(day))
  );
}

/** A new calendar (`id` null) or a new version of one (If-Match = the version shown). */
export async function saveCalendar(
  id: string | null,
  version: number,
  input: CalendarInput,
): Promise<Done> {
  if (!validCalendar(input) || (id !== null && (!UUID.test(id) || !Number.isInteger(version))))
    return invalid;
  const body: CalendarInput = {
    name: input.name.trim(),
    time_zone: input.time_zone?.trim() || null,
    work_week: input.work_week,
    day_start: input.day_start,
    day_end: input.day_end,
    official_holidays: input.official_holidays,
    holidays: input.holidays,
  };
  if (id === null) return send('/calendars', post(body));
  return send(`/calendars/${id}`, json('PUT', body, { 'if-match': `"${version}"` }));
}
