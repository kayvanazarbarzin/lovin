import { describe, expect, it } from 'vitest';
import { planLines } from '../ai/plan.ts';
import { voiceSections } from '../content/voice-suggest.ts';
import { stepsOf } from './suggestions.ts';

const copy = (text: string) => ({
  promptKey: 'marketing.campaign_plan',
  promptVersion: 1,
  modelVersion: 'qwen2.5:7b',
  traceId: '00000000-0000-4000-8000-000000000001',
  sources: [],
  text,
  flags: [],
  removed: { uncited_claim: 0, forbidden_word: 0 },
});
const lines = (text: string) =>
  planLines(text).map((line) => ({ fields: line.fields, copy: copy(line.text) }));
const segments = [
  { version_id: '00000000-0000-4000-8000-00000000000a', name: 'تلگرام', channel: 'telegram' },
  { version_id: '00000000-0000-4000-8000-00000000000b', name: 'خبرنامه', channel: 'email' },
];

describe('planLines', () => {
  it('reads fields and the text; drops list markers, table pipes and lines without fields', () => {
    expect(planLines('مقدمه\n1. telegram | 0 | S1 | سلام\n| email | ۳ | - | دعوت |')).toEqual([
      { fields: ['telegram', '0', 'S1'], text: 'سلام' },
      { fields: ['email', '۳', '-'], text: 'دعوت' },
    ]);
  });
});

describe('stepsOf', () => {
  it('keeps valid steps in day order and drops unknown channels, out-of-period days and empty text', () => {
    const text = [
      'Email | ۵ | S2 | دعوت به دمو',
      'telegram | 0 | S2 | معرفی',
      'fax | 1 | - | قدیمی',
      'bale | 15 | - | دیر',
      'sms | 2 | - | ',
      'manual | 1 | - | دستی',
    ].join('\n');
    expect(stepsOf(lines(text), { days: 14, segments })).toEqual([
      expect.objectContaining({ channel: 'telegram', day: 0, segment_version_id: null }),
      expect.objectContaining({
        channel: 'email',
        day: 5,
        segment_version_id: segments[1]?.version_id,
      }),
    ]);
  });
});

describe('voiceSections', () => {
  const core = {
    audience: 'الف',
    value_proposition: 'ب',
    personality: 'قدیمی',
    tone: 'قدیمی',
    key_messages: [],
    pillars: ['سادگی'],
    colours: [],
    logo_asset_id: null,
    words: { allowed: [], forbidden: ['ارزان'] },
    ctas: ['قبلی'],
    legal_requirements: [],
    red_lines: [],
    sources: [],
  };
  it('takes tone, personality and up to three ctas; keeps every other section', () => {
    const text = 'tone | گرم و دقیق\ncta | یک\ncta | دو\ncta | سه\ncta | چهار\nother | نه';
    expect(voiceSections(core, lines(text))).toEqual({
      ...core,
      tone: 'گرم و دقیق',
      ctas: ['یک', 'دو', 'سه'],
    });
  });
  it('is null when nothing usable came back', () => {
    expect(voiceSections(core, lines('سلام'))).toBeNull();
  });
});
