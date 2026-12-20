import { describe, expect, it } from 'vitest';
import { nextProblemsHref, problemLabels } from './account-problem-model.ts';

describe('accounts to fix (T-583)', () => {
  it('labels known problems with the account form messages and drops the rest', () => {
    expect(problemLabels(['INVALID_PROVINCE', 'UNKNOWN_TIER', 'SOMETHING_NEW'])).toEqual([
      'crm.problem.province',
      'crm.problem.tier',
    ]);
    expect(problemLabels(['toString'])).toEqual([]);
  });

  it('pages on the same page with the API cursor', () => {
    expect(nextProblemsHref('a+b/c')).toBe('/crm/accounts/problems?cursor=a%2Bb%2Fc');
    expect(nextProblemsHref(null)).toBeNull();
  });
});
