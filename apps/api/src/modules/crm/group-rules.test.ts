import { describe, expect, it } from 'vitest';
import { compileRule, groupRule } from './group-rules.ts';

const tehranIt = {
  any: [
    {
      all: [
        { attribute: 'industry', op: 'in', values: ['فناوري'] },
        { attribute: 'province', op: 'in', values: ['tehran'] },
      ],
    },
    { all: [{ attribute: 'postal_code', op: 'not_in', values: ['۱۹۹'] }] },
  ],
};

describe('group rules', () => {
  it('normalizes values at the edge and refuses a wrong shape', () => {
    const rule = groupRule.parse(tehranIt);
    expect(rule.any[0]?.all[0]?.values).toEqual(['فناوری']);
    expect(rule.any[1]?.all[0]?.values).toEqual(['199']);
    const team = { attribute: 'team', op: 'in', values: ['not-a-team'] };
    expect(groupRule.safeParse({ any: [{ all: [team] }] }).success).toBe(false);
    const country = { attribute: 'country', op: 'in', values: ['ir'] };
    expect(groupRule.parse({ any: [{ all: [country] }] }).any[0]?.all[0]?.values).toEqual(['IR']);
  });

  it('compiles AND inside a set and OR between sets, with numbered parameters', () => {
    const sql = compileRule(groupRule.parse(tehranIt), 3, 'r.');
    expect(sql.text).toBe(
      "((coalesce(r.fields->>'industry', '') = ANY ($3::text[]) AND " +
        "coalesce(r.fields->>'province', '') = ANY ($4::text[])) OR " +
        "(NOT (coalesce(r.fields->>'postal_code', '') LIKE ANY ($5::text[]))))",
    );
    expect(sql.values).toEqual([['فناوری'], ['tehran'], ['199%']]);
  });

  it('matches nothing without condition sets', () => {
    expect(compileRule({ any: [] }, 1)).toEqual({ text: 'FALSE', values: [] });
  });
});
