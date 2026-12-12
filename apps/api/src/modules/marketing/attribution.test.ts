import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_MODELS,
  creditDeal,
  inWindow,
  splitCents,
  type AttributionModel,
  type JourneyTouch,
} from './attribution.ts';

const wonAt = new Date('2027-01-31T00:00:00Z');
const daysBefore = (days: number) => new Date(wonAt.getTime() - days * 86_400_000);
const touch = (campaign: string, channel: string, days: number): JourneyTouch => ({
  campaign_id: campaign,
  channel,
  touched_at: daysBefore(days),
  key: `${campaign}-${days}`,
});

// A: yektanet 14 days and 7 days before the win, B: bale on the day of the win (half-life 7).
const journey = [touch('B', 'bale', 0), touch('A', 'yektanet', 14), touch('A', 'yektanet', 7)];
const credit = (model: AttributionModel, touches = journey, amountCents = 700_000_000) =>
  creditDeal({ model, touches, amountCents, wonAt, halfLifeDays: 7 }).map((item) => [
    `${item.campaign_id}|${item.channel}`,
    item.credit,
    item.touches,
  ]);

describe('attribution models', () => {
  it('credit the hand-computed shares of a three-touch journey', () => {
    expect(credit('first_touch')).toEqual([['A|yektanet', 700_000_000, 2]]);
    expect(credit('last_touch')).toEqual([['B|bale', 700_000_000, 1]]);
    // 2/3 and 1/3 of 7,000,000.00: the odd cent goes to the larger remainder.
    expect(credit('linear')).toEqual([
      ['A|yektanet', 466_666_667, 2],
      ['B|bale', 233_333_333, 1],
    ]);
    // weights 1/4, 1/2 and 1 → 3/7 and 4/7.
    expect(credit('time_decay')).toEqual([
      ['A|yektanet', 300_000_000, 2],
      ['B|bale', 400_000_000, 1],
    ]);
    // 40 % first, 20 % middle, 40 % last.
    expect(credit('position_based')).toEqual([
      ['A|yektanet', 420_000_000, 2],
      ['B|bale', 280_000_000, 1],
    ]);
  });

  it('sum every model to the amount, gives one or two touches all or half', () => {
    for (const model of ATTRIBUTION_MODELS) {
      const credits = creditDeal({
        model,
        touches: journey,
        amountCents: 1_000_001,
        wonAt,
        halfLifeDays: 3,
      });
      expect(credits.reduce((sum, item) => sum + item.credit, 0)).toBe(1_000_001);
    }
    expect(credit('position_based', [touch('A', '', 3)], 100)).toEqual([['A|', 100, 1]]);
    expect(credit('position_based', [touch('A', '', 3), touch('B', '', 1)], 101)).toEqual([
      ['A|', 51, 1],
      ['B|', 50, 1],
    ]);
    expect(credit('linear', [], 100)).toEqual([]);
  });

  it('splits cents exactly and keeps the window', () => {
    expect(splitCents(100, [1 / 3, 1 / 3, 1 / 3])).toEqual([34, 33, 33]);
    expect(splitCents(1, [0.5, 0.5])).toEqual([1, 0]);
    expect(inWindow(touch('A', '', 90), wonAt, 90)).toBe(true);
    expect(inWindow(touch('A', '', 90.01), wonAt, 90)).toBe(false);
    expect(inWindow(touch('A', '', -1), wonAt, 90)).toBe(false);
  });
});
