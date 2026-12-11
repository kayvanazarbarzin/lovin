import { describe, expect, it } from 'vitest';
import { completeRule, isListed, newSet, readValues } from './group-model.ts';

describe('customer group model', () => {
  it('reads typed values split by Latin or Persian commas, without repeats', () => {
    expect(readValues('۱۳۱، 141 ,\n131, ')).toEqual(['131', '141']);
    expect(readValues('')).toEqual([]);
  });

  it('sends a rule only when every condition has a value, dropping empty sets', () => {
    const filled = {
      all: [{ attribute: 'province' as const, op: 'in' as const, values: ['tehran'] }],
    };
    expect(completeRule({ any: [filled, { all: [] }] })).toEqual({ any: [filled] });
    expect(completeRule({ any: [filled, newSet()] })).toBeNull();
  });

  it('knows which attributes are picked from a list', () => {
    expect(isListed('province')).toBe(true);
    expect(isListed('city')).toBe(false);
  });
});
