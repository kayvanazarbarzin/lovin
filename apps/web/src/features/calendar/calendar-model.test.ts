import { describe, expect, it } from 'vitest';
import {
  anchorParam,
  dayLabel,
  daysOf,
  itemsOn,
  kanbanColumns,
  movedTime,
  rangeOf,
  readAnchor,
  readMode,
  stepAnchor,
  type CalendarItem,
} from './calendar-model.ts';

const NOW = new Date('2026-12-09T08:00:00Z'); // 1405-09-18
const ESFAND = { year: 1405, month: 12, day: 1 };
const item = (starts_at: string | null, status = 'scheduled'): CalendarItem => ({
  kind: 'content',
  id: crypto.randomUUID(),
  title: 'پست نوروزی',
  starts_at,
  status,
  version: 1,
  editable: true,
  campaign: null,
  channel: null,
  format: 'caption',
  draft_id: crypto.randomUUID(),
});
const day = (weeks: ReturnType<typeof daysOf>, date: string) => {
  const found = weeks.flat().find((cell) => anchorParam(cell.date) === date);
  if (!found) throw new Error(`no ${date}`);
  return found;
};

describe('calendar URL', () => {
  it('reads the view and the Jalali anchor, defaulting to month and today', () => {
    expect(readMode('week')).toBe('week');
    expect(readMode('year')).toBe('month');
    expect(readAnchor('۱۴۰۵/۱۲/۲۹', NOW)).toEqual({ year: 1405, month: 12, day: 29 });
    expect(readAnchor('1405-12-30', NOW)).toEqual({ year: 1405, month: 9, day: 18 }); // no 30 Esfand
    expect(anchorParam({ year: 1406, month: 1, day: 1 })).toBe('1406-01-01');
    expect(stepAnchor('kanban', ESFAND, 1)).toEqual({ year: 1406, month: 1, day: 1 });
  });
});

describe('month around Nowruz 1406', () => {
  const weeks = daysOf('month', ESFAND, NOW);

  it('ends Esfand 1405 on day 29 and shows 1 Farvardin 1406 in the last week', () => {
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    const last = day(weeks, '1405-12-29');
    const nowruz = day(weeks, '1406-01-01');
    expect(last.start.toISOString()).toBe('2027-03-19T20:30:00.000Z');
    expect(nowruz.start.toISOString()).toBe('2027-03-20T20:30:00.000Z');
    expect(nowruz.inMonth).toBe(false);
    expect(dayLabel(nowruz, 'fa')).toBe('۱ فروردین ۱۴۰۶');
    const { from, to } = rangeOf(weeks);
    expect(from <= day(weeks, '1405-12-01').start && to >= nowruz.end).toBe(true);
  });

  it('places items by the Tehran day, also just after midnight', () => {
    const beforeMidnight = item('2027-03-20T20:29:00Z');
    const afterMidnight = item('2027-03-20T20:31:00Z');
    const items = [beforeMidnight, afterMidnight, item(null)];
    expect(itemsOn(day(weeks, '1405-12-29'), items)).toEqual([beforeMidnight]);
    expect(itemsOn(day(weeks, '1406-01-01'), items)).toEqual([afterMidnight]);
  });

  it('keeps the Tehran time of day when moved; unscheduled content lands at 10:00', () => {
    const nowruz = day(weeks, '1406-01-01');
    expect(movedTime('2027-03-18T06:30:00Z', nowruz).toISOString()).toBe(
      '2027-03-21T06:30:00.000Z',
    );
    expect(movedTime(null, nowruz).toISOString()).toBe('2027-03-21T06:30:00.000Z');
  });
});

describe('editorial kanban', () => {
  it('groups dated and unscheduled items by stage', () => {
    const approved = item(null, 'approved');
    const columns = kanbanColumns({
      items: [item('2027-03-21T06:30:00Z')],
      unscheduled: [approved],
    });
    expect(columns.find((column) => column.status === 'approved')?.items).toEqual([approved]);
    expect(columns.find((column) => column.status === 'scheduled')?.items).toHaveLength(1);
  });
});
