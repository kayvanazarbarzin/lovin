// A/B experiment statistics (T-510, MKT-009). Assignment: sha256(experiment id + ':' + subject id);
// its first 8 hex digits as a fraction of 2^32 fall into the variants' cumulative weights, so a
// subject always gets the same variant and the split follows the weights. Evaluation (fixed
// horizon, once every arm has its minimum sample): each variant against the baseline with a
// two-sided two-proportion z-test at the configured significance divided by the number of
// comparisons (Bonferroni), and a confidence interval of the difference in rates. Winner: the
// best variant significantly better than the baseline; the baseline when every variant is
// significantly worse; otherwise no winner.
import { createHash } from 'node:crypto';

export interface Arm {
  key: string;
  baseline: boolean;
  exposures: number;
  conversions: number;
}

export const subjectHash = (experimentId: string, subject: string) =>
  createHash('sha256').update(`${experimentId}:${subject}`).digest('hex');

/** The variant (index into `weights`) a subject hash falls into. */
export function assignIndex(hash: string, weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const point = (Number.parseInt(hash.slice(0, 8), 16) / 2 ** 32) * total;
  let edge = 0;
  for (const [index, weight] of weights.entries()) {
    edge += weight;
    if (point < edge) return index;
  }
  return weights.length - 1;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normalCdf(z: number) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

const horner = (coefficients: number[], x: number) =>
  coefficients.reduce((sum, coefficient) => sum * x + coefficient, 0);
const CENTRAL_TOP = [
  -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
  -3.066479806614716e1, 2.506628277459239,
];
const CENTRAL_BOTTOM = [
  -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
  -1.328068155288572e1, 1,
];
const TAIL_TOP = [
  -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
  4.374664141464968, 2.938163982698783,
];
const TAIL_BOTTOM = [
  7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416, 1,
];

/** Inverse standard normal CDF for p in [0.5, 1) (Acklam, relative error < 1.2e-9). */
export function normalQuantile(p: number) {
  if (p <= 0.97575) {
    const q = p - 0.5;
    return (horner(CENTRAL_TOP, q * q) * q) / horner(CENTRAL_BOTTOM, q * q);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -horner(TAIL_TOP, q) / horner(TAIL_BOTTOM, q);
}

const rate = (arm: Arm) => (arm.exposures ? arm.conversions / arm.exposures : 0);
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

export const sampleReached = (arms: Arm[], minSample: number) =>
  arms.every((arm) => arm.exposures >= minSample);

/** One variant against the baseline at the (corrected) significance `alpha`. */
export function compare(baseline: Arm, variant: Arm, alpha: number) {
  const p1 = rate(baseline);
  const p2 = rate(variant);
  const n1 = baseline.exposures;
  const n2 = variant.exposures;
  const pooled = (baseline.conversions + variant.conversions) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const z = se ? (p2 - p1) / se : 0;
  const pValue = se ? 2 * (1 - normalCdf(Math.abs(z))) : 1;
  const margin =
    normalQuantile(1 - alpha / 2) * Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return {
    key: variant.key,
    difference: round(p2 - p1, 4),
    ci_low: round(p2 - p1 - margin, 4),
    ci_high: round(p2 - p1 + margin, 4),
    z: round(z, 3),
    p_value: round(pValue, 4),
    significant: pValue < alpha,
  };
}

export function evaluate(arms: Arm[], significance: number) {
  const baseline = arms.find((arm) => arm.baseline) as Arm;
  const others = arms.filter((arm) => !arm.baseline);
  const alpha = significance / others.length;
  const comparisons = others.map((arm) => compare(baseline, arm, alpha));
  const better = comparisons.filter((item) => item.significant && item.difference > 0);
  const best = better.sort((a, b) => b.difference - a.difference)[0];
  const allWorse = comparisons.every((item) => item.significant && item.difference < 0);
  const winner = best ? best.key : allWorse ? baseline.key : null;
  return {
    decision: winner ? ('winner' as const) : ('no_winner' as const),
    winner,
    significance,
    corrected_significance: round(alpha, 4),
    arms: arms.map((arm) => ({
      key: arm.key,
      exposures: arm.exposures,
      conversions: arm.conversions,
      rate: round(rate(arm), 4),
    })),
    comparisons,
  };
}
