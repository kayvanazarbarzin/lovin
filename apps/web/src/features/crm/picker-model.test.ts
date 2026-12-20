import { describe, expect, it } from 'vitest';
import { optionOf, pickerOptions } from './picker-model.ts';

const none = { value: '', label: 'بدون مخاطب' };
const sara = { value: 'a1', label: 'سارا احمدی' };
const ali = { value: 'b2', label: 'علی رضایی' };
const bahram = { value: 'c3', label: 'بهرام نیک‌نام' };

describe('record picker choices (T-578)', () => {
  it('puts "none" first, then the shown records, each once', () => {
    expect(pickerOptions({ empty: none, shown: [sara, ali], picked: sara })).toEqual([
      none,
      sara,
      ali,
    ]);
    expect(pickerOptions({ shown: [sara, ali], picked: null })).toEqual([sara, ali]);
    expect(pickerOptions({ empty: none, shown: [none, ali], picked: none })).toEqual([none, ali]);
  });

  it('keeps the current pick when a search does not match it', () => {
    expect(pickerOptions({ empty: none, shown: [ali], picked: bahram })).toEqual([
      none,
      bahram,
      ali,
    ]);
    expect(pickerOptions({ empty: none, shown: [], picked: bahram })).toEqual([none, bahram]);
  });

  it('finds the option of a value in the first list that has it', () => {
    const renamed = { value: 'c3', label: 'بهرام' };
    expect(optionOf('c3', [sara], [renamed], bahram)).toBe(renamed);
    expect(optionOf('c3', [sara], null, bahram)).toBe(bahram);
    expect(optionOf('zz', [sara], null)).toBeNull();
  });
});
