import { describe, expect, it } from 'vitest';
import { IRAN_PROVINCES, isIranPostalCode, isIranProvince, normalizePostalCode } from './iran.ts';
import { messageKeys } from './messages.ts';

describe('Iran address data (T-536)', () => {
  it('has 31 unique provinces, each with a UI text', () => {
    expect(new Set(IRAN_PROVINCES).size).toBe(31);
    const keys = new Set<string>(messageKeys);
    expect(IRAN_PROVINCES.filter((code) => !keys.has(`province.${code}`))).toEqual([]);
    expect(isIranProvince('tehran')).toBe(true);
    expect(isIranProvince('Tehran')).toBe(false);
  });

  it('normalises Persian and Arabic digits, spaces and dashes in postal codes', () => {
    expect(normalizePostalCode('۱۳۱۴۵-۶۷۸۹۰')).toBe('1314567890');
    expect(normalizePostalCode('١٣١٤٥ ٦٧٨٩٠')).toBe('1314567890');
    expect(isIranPostalCode('1314567890')).toBe(true);
    expect(isIranPostalCode('131456789')).toBe(false);
    expect(isIranPostalCode('13145678a0')).toBe(false);
  });
});
