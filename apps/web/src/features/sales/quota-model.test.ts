import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  monthName,
  ownerLabel,
  periodLabel,
  QUOTA_PROBLEMS,
  quotaDraft,
  quotaPatch,
  territoryChoices,
  typedNumber,
  validPeriod,
  validQuota,
  validQuotaPatch,
  validTerritory,
} from './quota-model.ts';

const id = '00000000-0000-4000-8000-000000000001';

describe('quota model', () => {
  it('labels Jalali months and quarters in both languages', () => {
    const fa = translator('fa');
    expect(periodLabel({ kind: 'month', year: 1405, number: 7 }, fa, 'fa')).toBe('مهر ۱۴۰۵');
    expect(periodLabel({ kind: 'month', year: 1405, number: 12 }, fa, 'fa')).toBe('اسفند ۱۴۰۵');
    expect(periodLabel({ kind: 'quarter', year: 1405, number: 3 }, fa, 'fa')).toBe('فصل ۳ ۱۴۰۵');
    const en = translator('en');
    expect(periodLabel({ kind: 'quarter', year: 1405, number: 3 }, en, 'en')).toBe('Q3 1405');
    expect(monthName(1, 'fa')).toBe('فروردین');
  });

  it('checks the period, the quota and the territory input', () => {
    expect(typedNumber('۵٬۰۰۰٬۰۰۰')).toBe(5_000_000);
    expect(typedNumber('۱۲a')).toBeNaN();
    expect(validPeriod({ kind: 'quarter', year: 1405, number: 5 })).toBe(false);
    expect(validPeriod({ kind: 'month', year: 1405, number: 12 })).toBe(true);
    const quota = {
      owner_type: 'team' as const,
      owner_id: id,
      period: { kind: 'month' as const, year: 1405, number: 7 },
      target_amount: 10,
    };
    expect(validQuota(quota)).toBe(true);
    expect(validQuota({ ...quota, target_amount: 0 })).toBe(false);
    expect(validQuota({ ...quota, team_id: 'x' })).toBe(false);
    expect(validTerritory({ name: 'تهران', group_ids: [id] })).toBe(true);
    expect(validTerritory({ name: ' ', group_ids: [id] })).toBe(false);
    expect(validTerritory({ name: 'تهران', group_ids: [id, id] })).toBe(false);
  });

  it("offers the group list plus the edited territory's own groups once", () => {
    const other = '00000000-0000-4000-8000-000000000002';
    const groups = [{ id, name: 'تهران' }];
    expect(territoryChoices(groups, null)).toEqual(groups);
    const territory = {
      id: other,
      name: 'قلمرو',
      version: 1,
      groups: [
        { id, key: 'tehran', name: 'تهران' },
        { id: other, key: 'karaj', name: 'کرج' },
      ],
    };
    expect(territoryChoices(groups, territory)).toEqual([...groups, { id: other, name: 'کرج' }]);
    expect(territoryChoices([], territory).map((group) => group.name)).toEqual(['تهران', 'کرج']);
  });

  it("starts an edit with the quota's own period and amount and sends only those", () => {
    const quota = {
      id,
      owner_type: 'territory' as const,
      owner_id: id,
      owner_name: 'قلمرو تهران',
      team_id: id,
      team_name: 'فروش',
      period: { kind: 'quarter' as const, year: 1405, number: 3 },
      target_amount: 2_500_000,
      currency: 'IRR',
      version: 4,
    };
    const draft = quotaDraft(quota);
    expect(draft).toMatchObject({ kind: 'quarter', number: '3', year: '1405', amount: '2500000' });
    const patch = quotaPatch({ ...draft, kind: 'month', number: '8', amount: '۳٬۰۰۰٬۰۰۰' });
    expect(patch).toEqual({ period: { kind: 'month', year: 1405, number: 8 }, target_amount: 3e6 });
    expect(validQuotaPatch(patch)).toBe(true);
    expect(validQuotaPatch(quotaPatch({ ...draft, amount: '' }))).toBe(false);
    expect(validQuotaPatch(quotaPatch({ ...draft, year: '۹۹' }))).toBe(false);
    expect(ownerLabel(quota, translator('fa'))).toBe('قلمرو: قلمرو تهران');
    expect(ownerLabel({ ...quota, owner_name: null }, translator('fa'))).toBe('قلمرو: —');
  });

  it('names a stale version in words', () => {
    expect(QUOTA_PROBLEMS.VERSION_CONFLICT).toBe('quota.problem.stale');
  });
});
