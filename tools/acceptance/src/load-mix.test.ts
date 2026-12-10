import { describe, expect, it } from 'vitest';
import { figures, MIX, quantile, rotation, summarize, USERS } from './load-mix.ts';
import { checks, type LoadResult } from './load-report.ts';

describe('load mix (T-415)', () => {
  it('has 200 users and a rotation with each class as often as its weight', () => {
    expect(Object.values(USERS).reduce((sum, count) => sum + count, 0)).toBe(200);
    const slots = rotation();
    expect(slots).toHaveLength(100);
    for (const item of MIX) {
      expect(slots.filter((name) => name === item.name)).toHaveLength(item.weight);
    }
    const writes = new Set(MIX.filter((item) => item.kind === 'write').map((item) => item.name));
    expect(slots.filter((name) => writes.has(name))).toHaveLength(20);
  });

  it('spreads a class over the rotation instead of bunching it', () => {
    const slots = rotation();
    const leadLists = slots.flatMap((name, index) => (name === 'lead_list' ? [index] : []));
    const gaps = leadLists.slice(1).map((index, n) => index - (leadLists[n] ?? 0));
    // 20 % of the slots: ideally every 5th; never more than twice that apart.
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10);
  });

  it('refuses a mix that does not add up to 100 %', () => {
    const half = { name: 'board', kind: 'read', weight: 50, groups: ['reviewer'] } as const;
    expect(() => rotation([{ ...half, groups: [...half.groups] }])).toThrow(/50 %/);
  });

  it('takes nearest-rank quantiles and counts errors (4xx, 5xx, no answer)', () => {
    const sorted = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(quantile(sorted, 0.95)).toBe(95);
    expect(quantile([], 0.5)).toBeNaN();
    const result = figures([
      { ms: 10, status: 200 },
      { ms: 20, status: 201 },
      { ms: 30, status: 409 },
      { ms: 40, status: 0 },
    ]);
    expect(result).toMatchObject({ count: 4, errors: 2, p50: 20, max: 40 });
  });

  it('summarizes reads and writes apart and judges the budgets', () => {
    const summary = summarize([
      { name: 'lead_list', ms: 100, status: 200 },
      { name: 'board', ms: 600, status: 200 },
      { name: 'lead_create', ms: 900, status: 201 },
    ]);
    expect(summary.read.count).toBe(2);
    expect(summary.write.p95).toBe(900);
    const result = {
      plan: { rate: 50, warmupSeconds: 30, seconds: 300, users: USERS },
      achievedRate: 49.9,
      summary,
      kpi03: figures([{ ms: 1200, status: 200 }]),
    } as LoadResult;
    const verdicts = Object.fromEntries(checks(result).map((item) => [item.name, item.ok]));
    expect(verdicts).toEqual({
      'read p95 < 500 ms': false,
      'write p95 < 1000 ms': true,
      'KPI-03 p95 < 5 s': true,
      'error rate < 1 %': true,
      'rate held (≥ 95 % of the target)': true,
    });
  });
});
