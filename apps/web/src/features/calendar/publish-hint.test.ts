import { describe, expect, it } from 'vitest';
import { ratePercent, readHintChannel } from './PublishHint.tsx';

describe('publish hint helpers', () => {
  it('reads a known channel, else Telegram', () => {
    expect(readHintChannel('bale')).toBe('bale');
    expect(readHintChannel('fax')).toBe('telegram');
    expect(readHintChannel(['bale'])).toBe('telegram');
  });
  it('shows the rate as a percentage with one decimal', () => {
    expect(ratePercent(0.12)).toBe(12);
    expect(ratePercent(0.12345)).toBe(12.3);
  });
});
