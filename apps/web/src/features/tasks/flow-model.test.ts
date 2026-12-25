import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  apiQuery,
  durationText,
  pageHref,
  pickBoard,
  readSelection,
  type BoardOption,
} from './flow-model.ts';

const boards: BoardOption[] = [
  { id: 'b1', name: 'محتوا' },
  { id: 'b2', name: 'فروش' },
];
// 1 and 2 Dey 1405 start in Tehran at these instants.
const DAY = '2026-12-21T20:30:00.000Z';
const NEXT_DAY = '2026-12-22T20:30:00.000Z';
const HOUR = 3600;

describe('the address of the task flow report', () => {
  it('reads the board and the days, and ignores a day that is no date', () => {
    expect(readSelection({ board: 'b2', from: DAY, to: DAY })).toEqual({
      ...{ board: 'b2', from: DAY, to: DAY },
    });
    expect(readSelection({ board: ['b1', 'b2'], from: 'دیروز' })).toEqual({});
  });

  it('falls back to the first board', () => {
    expect(pickBoard(boards, 'b2')?.name).toBe('فروش');
    expect(pickBoard(boards, 'gone')?.name).toBe('محتوا');
    expect(pickBoard([], 'b1')).toBeUndefined();
  });

  it('keeps the selection in the page address', () => {
    expect(pageHref({})).toBe('/analytics/tasks');
    expect(pageHref({ board: 'b1' })).toBe('/analytics/tasks?board=b1');
  });

  it('asks the API up to the end of the last day', () => {
    const query = new URLSearchParams(apiQuery('b1', { from: DAY, to: DAY }));
    expect(Object.fromEntries(query)).toEqual({ board_id: 'b1', from: DAY, to: NEXT_DAY });
    expect(apiQuery('b1', {})).toBe('board_id=b1');
  });
});

describe('durations in words', () => {
  const fa = (seconds: number) => durationText(seconds, translator('fa'), 'fa');

  it('names the two largest units and leaves a zero one out', () => {
    expect(fa(51 * HOUR)).toBe('۲ روز و ۳ ساعت');
    expect(fa(48 * HOUR)).toBe('۲ روز');
    expect(fa(3.5 * HOUR)).toBe('۳ ساعت و ۳۰ دقیقه');
    expect(fa(90)).toBe('۲ دقیقه');
    expect(durationText(51 * HOUR, translator('en'), 'en')).toBe('2 days, 3 hours');
  });

  it('rounds up into the next unit instead of showing sixty minutes', () => {
    expect(fa(2 * HOUR - 10)).toBe('۲ ساعت');
    expect(fa(24 * HOUR - 10)).toBe('۱ روز');
    expect(fa(48 * HOUR - 600)).toBe('۲ روز');
  });

  it('says so when it is under a minute', () => {
    expect(fa(0)).toBe('کمتر از یک دقیقه');
    expect(fa(29)).toBe('کمتر از یک دقیقه');
  });
});
