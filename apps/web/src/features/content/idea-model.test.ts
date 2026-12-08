import { describe, expect, it } from 'vitest';
import {
  briefInput,
  ideaInput,
  parseSources,
  scorePercent,
  splitTags,
  type BriefForm,
  type IdeaForm,
} from './idea-model.ts';

const BRAND = '0b7e0a4c-6d1f-4f8a-9a55-1b2c3d4e5f60';
const idea: IdeaForm = {
  brand_id: BRAND,
  body: '  ویدیوی کوتاه  ',
  link: '',
  brief_id: '',
  asset_id: '',
  voice_asset_id: '',
  category: ' ویدئو ',
  tags: 'نوروز، ویدئو, نوروز',
  priority: '',
  source: '',
};
const brief: BriefForm = {
  brand_id: BRAND,
  title: 'بریف نوروز',
  goal: '',
  audience: '',
  channel: 'بله',
  format: '',
  time_budget_hours: '16',
  constraints: '',
  sources: 'گزارش فروش | https://example.com/r\nمصاحبه',
};

describe('idea model', () => {
  it('splits tags on Persian and Latin commas without repeats', () => {
    expect(splitTags('نوروز، ویدئو, نوروز\n ')).toEqual(['نوروز', 'ویدئو']);
  });

  it('turns the idea form into the API body with defaults', () => {
    expect(ideaInput(idea)).toEqual({
      ok: true,
      value: {
        brand_id: BRAND,
        body: 'ویدیوی کوتاه',
        link: null,
        brief_id: null,
        asset_id: null,
        voice_asset_id: null,
        category: 'ویدئو',
        tags: ['نوروز', 'ویدئو'],
        priority: 3,
        source: '',
      },
    });
  });

  it('refuses an empty body, a non-web link, a bad id or priority', () => {
    expect(ideaInput({ ...idea, body: ' ' }).ok).toBe(false);
    expect(ideaInput({ ...idea, link: 'javascript:alert(1)' }).ok).toBe(false);
    expect(ideaInput({ ...idea, asset_id: 'x' }).ok).toBe(false);
    expect(ideaInput({ ...idea, priority: '9' }).ok).toBe(false);
  });

  it('reads sources one per line as "title | url"', () => {
    expect(parseSources('الف | https://a.ir\nب')).toEqual({
      ok: true,
      value: [{ title: 'الف', url: 'https://a.ir' }, { title: 'ب' }],
    });
    expect(parseSources('الف | ftp://a').ok).toBe(false);
  });

  it('turns the brief form into the API body', () => {
    const parsed = briefInput(brief);
    expect(parsed).toMatchObject({ ok: true, value: { time_budget_hours: 16, channel: 'بله' } });
    expect(briefInput({ ...brief, time_budget_hours: '' })).toMatchObject({
      value: { time_budget_hours: null },
    });
    expect(briefInput({ ...brief, time_budget_hours: '1.5' }).ok).toBe(false);
    expect(briefInput({ ...brief, title: '' }).ok).toBe(false);
  });

  it('shows a score as a percent', () => {
    expect(scorePercent(0.876)).toBe(88);
  });
});
