import { describe, expect, it } from 'vitest';
import { voiceSections } from './voice-suggest.ts';

const line = (field: string, text: string) => ({
  fields: [field],
  copy: {
    promptKey: 'content.brand_voice',
    promptVersion: 1,
    modelVersion: 'qwen2.5:7b',
    traceId: '00000000-0000-4000-8000-000000000001',
    sources: [],
    text,
    flags: [],
    removed: { uncited_claim: 0, forbidden_word: 0 },
  },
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
    const lines = [
      line('tone', 'گرم و دقیق'),
      ...['یک', 'دو', 'سه', 'چهار'].map((text) => line('cta', text)),
      line('other', 'نه'),
    ];
    expect(voiceSections(core, lines)).toEqual({
      ...core,
      tone: 'گرم و دقیق',
      ctas: ['یک', 'دو', 'سه'],
    });
  });
  it('is null when nothing usable came back', () => {
    expect(voiceSections(core, [line('other', 'سلام')])).toBeNull();
  });
});
