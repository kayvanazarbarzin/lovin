import { describe, expect, it } from 'vitest';
import {
  assignIndex,
  compare,
  evaluate,
  normalCdf,
  normalQuantile,
  sampleReached,
  subjectHash,
  type Arm,
} from './experiment-stats.ts';

const arm = (key: string, exposures: number, conversions: number, baseline = false): Arm => ({
  key,
  baseline,
  exposures,
  conversions,
});

describe('experiment statistics', () => {
  it('has the normal distribution right', () => {
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-1.645)).toBeCloseTo(0.05, 3);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.995)).toBeCloseTo(2.575829, 5);
    expect(normalQuantile(0.95)).toBeCloseTo(1.644854, 5);
  });

  it('assigns deterministically within the weights', () => {
    const hash = subjectHash('e1', 'visitor-1');
    expect(assignIndex(hash, [50, 50])).toBe(assignIndex(subjectHash('e1', 'visitor-1'), [50, 50]));
    expect(assignIndex('00000000' + 'f'.repeat(56), [30, 70])).toBe(0);
    expect(assignIndex('ffffffff' + 'f'.repeat(56), [30, 70])).toBe(1);
    expect(assignIndex('4cccccc0' + '0'.repeat(56), [30, 70])).toBe(0); // just under 30 %
    expect(assignIndex('4d000000' + '0'.repeat(56), [30, 70])).toBe(1);
  });

  it('compares two proportions as computed by hand', () => {
    // 100/1000 vs 150/1000: pooled 0.125, se 0.014790, z 3.3806, p 0.0007.
    const result = compare(arm('a', 1000, 100, true), arm('b', 1000, 150), 0.05);
    expect(result).toMatchObject({ key: 'b', difference: 0.05, z: 3.381, significant: true });
    expect(result.p_value).toBeCloseTo(0.0007, 4);
    // CI: 0.05 ± 1.96 × sqrt(0.09/1000 + 0.1275/1000) = 0.05 ± 0.0289.
    expect(result.ci_low).toBeCloseTo(0.0211, 4);
    expect(result.ci_high).toBeCloseTo(0.0789, 4);
  });

  it('names a winner, the baseline or none', () => {
    expect(evaluate([arm('a', 1000, 100, true), arm('b', 1000, 150)], 0.05)).toMatchObject({
      decision: 'winner',
      winner: 'b',
    });
    expect(evaluate([arm('a', 1000, 150, true), arm('b', 1000, 100)], 0.05).winner).toBe('a');
    expect(evaluate([arm('a', 1000, 100, true), arm('b', 1000, 110)], 0.05)).toMatchObject({
      decision: 'no_winner',
      winner: null,
    });
    const three = evaluate(
      [arm('a', 1000, 100, true), arm('b', 1000, 130), arm('c', 1000, 160)],
      0.05,
    );
    expect(three).toMatchObject({ winner: 'c', corrected_significance: 0.025 });
    expect(sampleReached([arm('a', 99, 0), arm('b', 100, 0)], 100)).toBe(false);
  });
});
