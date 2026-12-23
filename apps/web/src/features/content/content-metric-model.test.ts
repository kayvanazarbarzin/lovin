import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { METRIC_KEYS, readAt, reasonKey, sourceKey } from './content-metric-model.ts';

describe('content metric model', () => {
  it('names each unknown reason in words and falls back for one it does not know', () => {
    const fa = translator('fa');
    expect(fa(reasonKey('channel_statistics_unavailable'))).toBe(
      'این کانال آماری به لاوین نمی‌دهد.',
    );
    expect(fa(reasonKey('no_short_link'))).toBe('نقطهٔ تماس این محتوا لینک کوتاه ندارد.');
    expect(fa(reasonKey('no_campaign'))).toBe('این محتوا به کمپینی وصل نیست.');
    expect(reasonKey('not_collected')).toBe('contentMetrics.reason.other');
  });

  it('names the source of a known number and reads the time of either kind', () => {
    const fa = translator('fa');
    expect(fa(sourceKey('short_link'))).toBe('لینک کوتاه');
    expect(fa(sourceKey('channel_api'))).toBe('آمار کانال');
    const at = '2026-12-23T08:00:00.000Z';
    expect(readAt({ status: 'known', value: 4, source: 'crm', fetched_at: at })).toBe(at);
    expect(readAt({ status: 'unknown', reason: 'no_campaign', checked_at: at })).toBe(at);
    expect(METRIC_KEYS).toEqual(['impressions', 'clicks', 'leads', 'conversions']);
  });
});
