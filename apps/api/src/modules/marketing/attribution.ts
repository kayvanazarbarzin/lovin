// Attribution models (T-506, MKT-008, SALE-010): how a won deal's amount is shared among the touches
// of its person inside the lookback window. Touches are ordered by time (ties by key). First- and
// last-touch give everything to one touch; linear shares equally; time-decay weighs a touch by
// 2^(-age / half-life), age = time from the touch to the win; position-based gives 40 % to the
// first and 40 % to the last touch and splits 20 % over the ones between (one touch: 100 %, two:
// 50/50). Touches of the same campaign and channel are added up. Credits are whole cents and sum to
// the deal's amount exactly (largest remainder).
export const ATTRIBUTION_MODELS = [
  'first_touch',
  'last_touch',
  'linear',
  'time_decay',
  'position_based',
] as const;
export type AttributionModel = (typeof ATTRIBUTION_MODELS)[number];
/** Models only the attribution table holds (the ROI report computes first/last-touch live). */
export const MULTI_TOUCH: readonly AttributionModel[] = ['linear', 'time_decay', 'position_based'];

export interface JourneyTouch {
  campaign_id: string;
  /** UTM source of the touch ('' = none) or the touchpoint's channel. */
  channel: string;
  touched_at: Date;
  /** Stable tie-breaker for touches at the same instant. */
  key: string;
}

export interface Credit {
  campaign_id: string;
  channel: string;
  /** Cents. */
  credit: number;
  share: number;
  touches: number;
}

const DAY_MS = 86_400_000;
const MIN_SHARE = 1e-6;
const pick = (item: { campaign_id: string; channel: string }) => ({
  campaign_id: item.campaign_id,
  channel: item.channel,
});

function weights(model: AttributionModel, touches: JourneyTouch[], wonAt: Date, halfLife: number) {
  const count = touches.length;
  if (model === 'first_touch') return touches.map((_, index) => (index === 0 ? 1 : 0));
  if (model === 'last_touch') return touches.map((_, index) => (index === count - 1 ? 1 : 0));
  if (model === 'linear') return touches.map(() => 1 / count);
  if (model === 'time_decay') {
    const raw = touches.map((touch) => {
      const ageDays = Math.max(0, wonAt.getTime() - touch.touched_at.getTime()) / DAY_MS;
      return 2 ** (-ageDays / halfLife);
    });
    const total = raw.reduce((sum, value) => sum + value, 0);
    return raw.map((value) => value / total);
  }
  if (count === 1) return [1];
  if (count === 2) return [0.5, 0.5];
  return touches.map((_, index) => (index === 0 || index === count - 1 ? 0.4 : 0.2 / (count - 2)));
}

/** Splits `cents` over the shares so the parts are whole and add up exactly. */
export function splitCents(cents: number, shares: number[]) {
  const raw = shares.map((share) => cents * share);
  const parts = raw.map((value) => Math.floor(value + 1e-9));
  let left = cents - parts.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, rest: value - Math.floor(value + 1e-9) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index] = (parts[index] as number) + 1;
    left -= 1;
  }
  return parts;
}

const byTime = (a: JourneyTouch, b: JourneyTouch) =>
  a.touched_at.getTime() - b.touched_at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The credits of one deal under one model; no touches → no credits. */
export function creditDeal(input: {
  model: AttributionModel;
  touches: JourneyTouch[];
  amountCents: number;
  wonAt: Date;
  halfLifeDays: number;
}): Credit[] {
  const touches = [...input.touches].sort(byTime);
  if (!touches.length) return [];
  const touchWeights = weights(input.model, touches, input.wonAt, input.halfLifeDays);
  const groups = new Map<string, Omit<Credit, 'credit'>>();
  touches.forEach((touch, index) => {
    const key = `${touch.campaign_id}|${touch.channel}`;
    const group = groups.get(key) ?? { ...pick(touch), share: 0, touches: 0 };
    group.share += touchWeights[index] as number;
    group.touches += 1;
    groups.set(key, group);
  });
  // A share too small to store (an old touch under a short half-life) gets nothing.
  const credited = [...groups.values()].filter((group) => group.share >= MIN_SHARE);
  const total = credited.reduce((sum, group) => sum + group.share, 0);
  const cents = splitCents(
    input.amountCents,
    credited.map((group) => group.share / total),
  );
  return credited.map((group, index) => ({
    ...pick(group),
    credit: cents[index] as number,
    share: Math.max(MIN_SHARE, Math.round((group.share / total) * 1e6) / 1e6),
    touches: group.touches,
  }));
}

/** Touches the window keeps: not after the win and not older than the lookback. */
export const inWindow = (touch: JourneyTouch, wonAt: Date, lookbackDays: number) =>
  touch.touched_at.getTime() <= wonAt.getTime() &&
  touch.touched_at.getTime() >= wonAt.getTime() - lookbackDays * DAY_MS;
