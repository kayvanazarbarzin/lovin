import type { Access } from '@lavin/authz';
import type { Pipeline } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import {
  funnelReport,
  visibleFields,
  winLossReport,
  type DealGroup,
  type ReportInput,
} from './deal-report.ts';

const stages = {
  new: { id: 'new', name: 'جدید', probability: 10 },
  qualified: { id: 'qualified', name: 'واجد شرایط', probability: 30 },
  won: { id: 'won', name: 'موفق', probability: 100, outcome: 'won' as const },
  lost: { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' as const },
};
const v1: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    stages.new,
    stages.qualified,
    { id: 'proposal', name: 'پیشنهاد', probability: 50 },
    stages.won,
    stages.lost,
  ],
  transitions: { new: ['qualified', 'lost'], qualified: ['proposal'], proposal: ['won', 'lost'] },
};
// v2 drops the qualification stage and raises the proposal probability.
const v2: Pipeline = {
  ...v1,
  stages: [
    stages.new,
    { id: 'proposal', name: 'پیشنهاد', probability: 60 },
    stages.won,
    stages.lost,
  ],
  transitions: { new: ['proposal', 'lost'], proposal: ['won', 'lost'] },
};

const group = (version: number, stage: string, deals: number, amount: number): DealGroup => ({
  version,
  stage,
  deals,
  amount,
  lostReason: null,
});
const lost = (version: number, deals: number, amount: number, lostReason: string | null) => ({
  ...group(version, 'lost', deals, amount),
  lostReason,
});

const input: ReportInput = {
  published: v2,
  version: 2,
  pinned: new Map([
    [1, v1],
    [2, v2],
  ]),
  groups: [
    group(2, 'new', 2, 4000),
    group(1, 'qualified', 1, 2000),
    group(1, 'proposal', 1, 1000),
    group(2, 'proposal', 1, 3000),
    group(2, 'won', 2, 6500),
    group(1, 'won', 1, 500),
    lost(2, 2, 5000, 'قیمت'),
    lost(1, 1, 1000, 'قیمت'),
    lost(2, 1, 500, 'زمان‌بندی'),
    lost(2, 1, 0, null),
    group(2, 'ghost', 1, 999),
  ],
};
const all = { amount: true, lostReason: true };

describe('funnelReport', () => {
  it('matches the hand-computed funnel, weighting each deal by its pinned version', () => {
    expect(funnelReport(input, all, 'fa')).toEqual({
      pipeline_key: 'b2b',
      name: 'فروش سازمانی',
      version: 2,
      stages: [
        { ...stages.new, outcome: null, deals: 2, amount: 4000, weighted_amount: 400 },
        // proposal: 1000 × 50% (v1) + 3000 × 60% (v2)
        {
          id: 'proposal',
          name: 'پیشنهاد',
          probability: 60,
          outcome: null,
          deals: 2,
          amount: 4000,
          weighted_amount: 2300,
        },
        { ...stages.won, deals: 3, amount: 7000, weighted_amount: 7000 },
        { ...stages.lost, deals: 5, amount: 6500, weighted_amount: 0 },
        { ...stages.qualified, outcome: null, deals: 1, amount: 2000, weighted_amount: 600 },
      ],
      open: { deals: 5, amount: 10000, weighted_amount: 3300 },
    });
  });

  it('leaves out amounts the caller may not see', () => {
    const report = funnelReport(input, { amount: false, lostReason: true }, 'fa');
    expect(report.open).toEqual({ deals: 5 });
    expect(report.stages.every((stage) => !('amount' in stage))).toBe(true);
  });

  it('names the pipeline and stages in English where set, else in Persian (T-352)', () => {
    const named: Pipeline = {
      ...v2,
      name: { fa: 'فروش سازمانی', en: 'Enterprise sales' },
      stages: v2.stages.map((stage) =>
        stage.id === 'won' ? { ...stage, name: { fa: 'موفق', en: 'Won' } } : stage,
      ),
    };
    const pinned = new Map([
      [1, v1],
      [2, named],
    ]);
    const report = funnelReport({ ...input, published: named, pinned }, all, 'en');
    expect(report.name).toBe('Enterprise sales');
    expect(report.stages.map((stage) => stage.name)).toEqual([
      'جدید',
      'پیشنهاد',
      'Won',
      'ناموفق',
      'واجد شرایط',
    ]);
    expect(funnelReport({ ...input, published: named, pinned }, all, 'fa').name).toBe(
      'فروش سازمانی',
    );
  });
});

describe('winLossReport', () => {
  it('matches the hand-computed win/loss and orders lost reasons', () => {
    expect(winLossReport(input, all)).toEqual({
      pipeline_key: 'b2b',
      version: 2,
      won: { deals: 3, amount: 7000 },
      lost: { deals: 5, amount: 6500 },
      win_rate: 0.375,
      lost_reasons: [
        { reason: 'قیمت', deals: 3, amount: 6000 },
        { reason: 'زمان‌بندی', deals: 1, amount: 500 },
        { reason: null, deals: 1, amount: 0 },
      ],
    });
  });

  it('has no win rate without closed deals and hides redacted fields', () => {
    const open = { ...input, groups: [group(2, 'new', 1, 100)] };
    expect(winLossReport(open, { amount: false, lostReason: false })).toEqual({
      pipeline_key: 'b2b',
      version: 2,
      won: { deals: 0 },
      lost: { deals: 0 },
      win_rate: null,
    });
  });
});

describe('visibleFields', () => {
  it('hides the totals of a deal field under a field policy', () => {
    const access = { redactions: { 'crm.deal': { amount: 'mask' } } } as unknown as Access;
    expect(visibleFields(access)).toEqual({ amount: false, lostReason: true });
    const free = { redactions: {} } as unknown as Access;
    expect(visibleFields(free)).toEqual({ amount: true, lostReason: true });
  });
});
