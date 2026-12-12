// The lead cohort page's choices (T-507): Jalali months `YYYY-MM` (default the last twelve), an
// optional team and territory, and a drilled cell. Months become instants in the tenant's zone
// (Tehran): `from` = the first month's start, `to` = the start of the month after the last.
import { fromJalali, jalaliOf, TEHRAN } from '@lavin/i18n';

export const LAST_OFFSET = 12;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface CohortCell {
  offset: number;
  converted: number;
  revenue?: number;
}

export interface CohortRow {
  month: string;
  leads: number;
  converted: number;
  conversion_rate: number | null;
  revenue?: number;
  cells: CohortCell[];
}

export interface CohortReport {
  rows: CohortRow[];
  options: { teams: Option[]; territories: Option[] };
}

type Option = { id: string; name: string };

export interface CohortSelection {
  from: string;
  to: string;
  team: string | null;
  territory: string | null;
  month: string | null;
  offset: number | null;
}

const indexOf = (month: string) => {
  const match = MONTH.exec(month);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
};
export const monthKey = (index: number) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** The last `count` Jalali months up to the current one, newest first. */
export function recentMonths(count: number, now = new Date()) {
  const today = jalaliOf(now, TEHRAN);
  const current = today.year * 12 + today.month - 1;
  return Array.from({ length: count }, (_, back) => monthKey(current - back));
}

/** Start of a `YYYY-MM` month (`after` = of the month after it) as an ISO instant. */
export function monthStart(month: string, after = false) {
  const index = (indexOf(month) ?? 0) + (after ? 1 : 0);
  return fromJalali(
    { year: Math.floor(index / 12), month: (index % 12) + 1, day: 1 },
    TEHRAN,
  ).toISOString();
}

type Search = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

export function readSelection(search: Search, now = new Date()): CohortSelection {
  const months = recentMonths(12, now);
  const pick = (value: string, fallback: string) => (indexOf(value) === null ? fallback : value);
  let from = pick(text(search['from']), months[months.length - 1] as string);
  let to = pick(text(search['to']), months[0] as string);
  if ((indexOf(from) ?? 0) > (indexOf(to) ?? 0)) [from, to] = [to, from];
  const offset = Number(text(search['offset']));
  const id = (value: string) => (UUID.test(value) ? value : null);
  return {
    from,
    to,
    team: id(text(search['team'])),
    territory: id(text(search['territory'])),
    month: indexOf(text(search['month'])) === null ? null : text(search['month']),
    offset:
      text(search['offset']) !== '' && Number.isInteger(offset) && offset >= 0
        ? Math.min(offset, LAST_OFFSET)
        : null,
  };
}

/** The API query of the selection (without the drilled cell). */
export function cohortQuery(selection: CohortSelection) {
  const query = new URLSearchParams({
    from: monthStart(selection.from),
    to: monthStart(selection.to, true),
  });
  if (selection.team) query.set('team_id', selection.team);
  if (selection.territory) query.set('territory_id', selection.territory);
  return query;
}

/** This page with the selection and a drilled cell. */
export function cellHref(selection: CohortSelection, month: string, offset: number | null) {
  const query = new URLSearchParams({ from: selection.from, to: selection.to, month });
  if (selection.team) query.set('team', selection.team);
  if (selection.territory) query.set('territory', selection.territory);
  if (offset !== null) query.set('offset', String(offset));
  return `/analytics/cohorts?${query.toString()}`;
}
