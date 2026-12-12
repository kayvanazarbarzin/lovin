import { describe, expect, it } from 'vitest';
import { channelKey, dayDate, driftStatus, percent, type DriftRow } from './quality-model.ts';

const row = (drop: number | null, drifting = false): DriftRow => ({
  channel: 'telegram',
  purpose: 'ai.reply',
  current_mean: 0.5,
  current_samples: 10,
  baseline_mean: 1,
  baseline_samples: 10,
  drop,
  drifting,
});

describe('quality model', () => {
  it('names provider channels, the in-app assistant and internal calls', () => {
    expect(channelKey('telegram')).toBe('channels.provider.telegram');
    expect(channelKey('app')).toBe('eval.quality.app');
    expect(channelKey(null)).toBe('eval.quality.internal');
    expect(channelKey('pigeon')).toBeNull();
  });

  it('reads drift status and formats scores and days', () => {
    expect(driftStatus(row(0.5, true))).toBe('eval.quality.status.drifting');
    expect(driftStatus(row(0.05))).toBe('eval.quality.status.normal');
    expect(driftStatus(row(null))).toBe('eval.quality.status.thin');
    expect(percent(0.456)).toBe(46);
    expect(percent(null)).toBeNull();
    expect(dayDate('2026-12-12').toISOString()).toBe('2026-12-12T12:00:00.000Z');
  });
});
