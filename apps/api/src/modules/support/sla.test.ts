import { describe, expect, it } from 'vitest';
import { businessDueAt, DEFAULT_CALENDAR, workDuration } from './sla.ts';

const due = (start: string, duration: string, holidays: string[] = []) =>
  businessDueAt(new Date(start), duration, { ...DEFAULT_CALENDAR, holidays }).toISOString();

describe('SLA on the Jalali working calendar (T-121)', () => {
  it('counts working hours inside one day and ends at closing time, not the next morning', () => {
    // Saturday 1404/02/13, 10:00 Tehran (+03:30).
    expect(due('2025-05-03T06:30:00Z', 'PT4H')).toBe('2025-05-03T10:30:00.000Z');
    expect(due('2025-05-03T04:30:00Z', 'PT9H')).toBe('2025-05-03T13:30:00.000Z');
  });

  it('starts the clock at the next opening when opened after hours (Thursday and Friday off)', () => {
    // Wednesday 18:00 Tehran → Saturday 08:00 + 2 h.
    expect(due('2025-05-07T14:30:00Z', 'PT2H')).toBe('2025-05-10T06:30:00.000Z');
  });

  it('a case opened before Nowruz skips 29 Esfand, the weekend and Nowruz 1–4', () => {
    // Tuesday 1403/12/28 16:00: 1 h that day; 29 Esfand, Thu, Fri, 1–4 Farvardin off;
    // the other 8 h on Tuesday 1404/01/05 → 16:00.
    expect(due('2025-03-18T12:30:00Z', 'P1D')).toBe('2025-03-25T12:30:00.000Z');
  });

  it('skips lunar holidays entered on the calendar', () => {
    expect(due('2025-03-18T12:30:00Z', 'P1D', ['2025-03-25'])).toBe('2025-03-26T12:30:00.000Z');
  });

  it('uses the offset in force on each day (Tehran DST in 1400, 15 Khordad holiday)', () => {
    // Wednesday 1400/03/12 16:00 (+04:30): 1 h; Thu, Fri (14 Khordad), Sat (15 Khordad) off.
    expect(due('2021-06-02T11:30:00Z', 'P1D')).toBe('2021-06-06T11:30:00.000Z');
  });

  it('honours a round-the-clock calendar without official holidays in another time zone', () => {
    const calendar = {
      timeZone: 'UTC',
      workWeek: [0, 1, 2, 3, 4, 5, 6],
      dayStart: '00:00',
      dayEnd: '24:00',
      holidays: [],
      officialHolidays: false,
    };
    const start = new Date('2026-06-01T10:00:00Z');
    expect(businessDueAt(start, 'PT90S', calendar).toISOString()).toBe('2026-06-01T10:01:30.000Z');
    // Nowruz 1405 (Saturday 2026-03-21) counts: 23:59 + 2 min crosses into 2 Farvardin.
    const nowruz = new Date('2026-03-21T23:59:00Z');
    expect(businessDueAt(nowruz, 'PT2M', calendar).toISOString()).toBe('2026-03-22T00:01:00.000Z');
  });

  it('refuses invalid durations and calendars without working hours', () => {
    expect(workDuration('P1DT1H', DEFAULT_CALENDAR)).toBe(10 * 3_600_000);
    for (const bad of ['P', 'PT', '4h', 'P1W', '${slaDuration}'])
      expect(() => workDuration(bad, DEFAULT_CALENDAR)).toThrow(RangeError);
    const closed = { ...DEFAULT_CALENDAR, workWeek: [] };
    expect(() => businessDueAt(new Date(), 'PT1H', closed)).toThrow(RangeError);
  });
});
