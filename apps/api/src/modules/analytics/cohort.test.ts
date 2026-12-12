import { describe, expect, it } from 'vitest';
import { buildCohorts, placeLead, type LeadWin } from './cohort.ts';

const zone = 'Asia/Tehran';
// 1405-07-01 = 2026-09-23; 1405-08-01 = 2026-10-23; 1405-09-01 = 2026-11-22 (Tehran).
const lead = (recordId: string, at: string) => ({ recordId, createdAt: new Date(at) });
const win = (at: string, amount: number, financial = true): LeadWin => ({
  wonAt: new Date(at),
  amount,
  financial,
});

describe('lead cohorts', () => {
  it('places a lead by its Jalali creation month and the month of its first win', () => {
    const wins = [win('2026-11-25T08:00:00Z', 5), win('2026-10-25T08:00:00Z', 1)];
    expect(placeLead(lead('1', '2026-09-23T08:00:00Z'), wins, zone)).toEqual({
      month: '1405-07',
      offset: 1,
    });
    // 20:31 UTC on 22 Sep is already 1 Mehr in Tehran.
    expect(placeLead(lead('2', '2026-09-22T20:31:00Z'), [], zone)).toEqual({
      month: '1405-07',
      offset: null,
    });
    expect(
      placeLead(lead('3', '2026-09-23T08:00:00Z'), [win('2026-09-01T08:00:00Z', 1)], zone),
    ).toEqual({ month: '1405-07', offset: 0 });
    expect(
      placeLead(lead('4', '2025-09-23T08:00:00Z'), [win('2027-03-01T08:00:00Z', 1)], zone),
    ).toEqual({ month: '1404-07', offset: 12 });
  });

  it('counts converted leads and revenue per offset; hides revenue without money', () => {
    const leads = [
      lead('1', '2026-09-23T08:00:00Z'),
      lead('2', '2026-09-30T08:00:00Z'),
      lead('3', '2026-10-24T08:00:00Z'),
    ];
    const wins = new Map([
      ['1', [win('2026-09-25T08:00:00Z', 100), win('2026-11-25T08:00:00Z', 50)]],
      ['3', [win('2026-10-30T08:00:00Z', 70, false)]],
    ]);
    const [mehr, aban] = buildCohorts({ leads, wins, timeZone: zone, money: true });
    expect(mehr).toMatchObject({ month: '1405-07', leads: 2, converted: 1, conversion_rate: 0.5 });
    expect(mehr?.revenue).toBe(150);
    expect(mehr?.cells.slice(0, 3)).toEqual([
      { offset: 0, converted: 1, revenue: 100 },
      { offset: 1, converted: 0, revenue: 0 },
      { offset: 2, converted: 0, revenue: 50 },
    ]);
    expect(aban).toMatchObject({ month: '1405-08', leads: 1, converted: 1, revenue: 0 });
    const [hidden] = buildCohorts({ leads, wins, timeZone: zone, money: false });
    expect(hidden).not.toHaveProperty('revenue');
    expect(hidden?.cells[0]).toEqual({ offset: 0, converted: 1 });
  });
});
