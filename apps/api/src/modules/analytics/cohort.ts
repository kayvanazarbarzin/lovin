// Lead cohorts (T-507, SALE-010): leads grouped by the Jalali month (tenant zone) they were created
// in; a lead converts when its first deal is won, and the cell of the month offset between its
// creation and that win counts it (offset 12 holds 12 months or later; a win dated before the lead
// counts as 0). Revenue: every won deal of the lead at the offset of its own win, only for callers
// who may see deal amounts. Conversion rate = converted / leads, four decimals.
import { jalaliOf } from '@lavin/i18n';

export const LAST_OFFSET = 12;

export interface CohortLead {
  recordId: string;
  createdAt: Date;
}

export interface LeadWin {
  wonAt: Date;
  amount: number;
  /** The deal is inside the caller's financial scope (its amount may be summed). */
  financial: boolean;
}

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

const monthIndex = (date: Date, timeZone: string) => {
  const day = jalaliOf(date, timeZone);
  return day.year * 12 + day.month - 1;
};
const monthKey = (index: number) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
const offsetOf = (from: number, to: number) => Math.min(LAST_OFFSET, Math.max(0, to - from));
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** The cohort month (`YYYY-MM`, Jalali) and first-win offset of a lead (null: not converted). */
export function placeLead(lead: CohortLead, wins: LeadWin[], timeZone: string) {
  const start = monthIndex(lead.createdAt, timeZone);
  const first = wins.reduce<Date | null>(
    (earliest, win) => (!earliest || win.wonAt < earliest ? win.wonAt : earliest),
    null,
  );
  return {
    month: monthKey(start),
    offset: first ? offsetOf(start, monthIndex(first, timeZone)) : null,
  };
}

function emptyRow(month: string, money: boolean): CohortRow {
  const cells = Array.from({ length: LAST_OFFSET + 1 }, (_, offset) => ({
    offset,
    converted: 0,
    ...(money ? { revenue: 0 } : {}),
  }));
  return { month, leads: 0, converted: 0, conversion_rate: null, cells };
}

export function buildCohorts(input: {
  leads: CohortLead[];
  wins: Map<string, LeadWin[]>;
  timeZone: string;
  money: boolean;
}): CohortRow[] {
  const rows = new Map<string, CohortRow>();
  for (const lead of input.leads) {
    const wins = input.wins.get(lead.recordId) ?? [];
    const place = placeLead(lead, wins, input.timeZone);
    const row = rows.get(place.month) ?? emptyRow(place.month, input.money);
    rows.set(place.month, row);
    row.leads += 1;
    if (place.offset === null) continue;
    row.converted += 1;
    (row.cells[place.offset] as CohortCell).converted += 1;
    if (!input.money) continue;
    const start = monthIndex(lead.createdAt, input.timeZone);
    for (const win of wins.filter((item) => item.financial)) {
      const cell = row.cells[offsetOf(start, monthIndex(win.wonAt, input.timeZone))] as CohortCell;
      cell.revenue = round((cell.revenue ?? 0) + win.amount, 2);
    }
  }
  return [...rows.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((row) => ({
      ...row,
      conversion_rate: row.leads ? round(row.converted / row.leads, 4) : null,
      ...(input.money
        ? {
            revenue: round(
              row.cells.reduce((sum, cell) => sum + (cell.revenue ?? 0), 0),
              2,
            ),
          }
        : {}),
    }));
}
