import { describe, expect, it } from 'vitest';
import { stepsOf } from './suggestions.ts';

const line = (fields: string[], text: string) => ({
  fields,
  copy: {
    promptKey: 'marketing.campaign_plan',
    promptVersion: 1,
    modelVersion: 'qwen2.5:7b',
    traceId: '00000000-0000-4000-8000-000000000001',
    sources: [],
    text,
    flags: [],
    removed: { uncited_claim: 0, forbidden_word: 0 },
  },
});
const segments = [
  { version_id: '00000000-0000-4000-8000-00000000000a', name: 'تلگرام', channel: 'telegram' },
  { version_id: '00000000-0000-4000-8000-00000000000b', name: 'خبرنامه', channel: 'email' },
];

describe('stepsOf', () => {
  it('keeps valid steps in day order and drops unknown channels, out-of-period days and empty text', () => {
    const lines = [
      line(['Email', '۵', 'S2'], 'دعوت به دمو'),
      line(['telegram', '0', 'S2'], 'معرفی'),
      line(['fax', '1', '-'], 'قدیمی'),
      line(['bale', '15', '-'], 'دیر'),
      line(['sms', '2', '-'], ''),
      line(['manual', '1', '-'], 'دستی'),
    ];
    expect(stepsOf(lines, { days: 14, segments })).toEqual([
      expect.objectContaining({ channel: 'telegram', day: 0, segment_version_id: null }),
      expect.objectContaining({
        channel: 'email',
        day: 5,
        segment_version_id: segments[1]?.version_id,
      }),
    ]);
  });
});
