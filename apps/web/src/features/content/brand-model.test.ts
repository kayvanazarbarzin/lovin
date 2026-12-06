import { describe, expect, it } from 'vitest';
import {
  diffSections,
  EMPTY_SECTIONS,
  fromForm,
  stepsFor,
  toForm,
  type CoreSections,
  type CoreVersion,
} from './brand-model.ts';

const sections: CoreSections = {
  ...EMPTY_SECTIONS,
  tone: 'رسمی',
  pillars: ['آموزش', 'نتیجه'],
  colours: [{ hex: '#1A73E8', name: 'آبی اصلی' }],
  words: { allowed: ['همراه'], forbidden: [] },
};

describe('brand core form', () => {
  it('round-trips sections through the form (one item per line, colour as "#hex name")', () => {
    const form = toForm(sections);
    expect(form.pillars).toBe('آموزش\nنتیجه');
    expect(form.colours).toBe('#1A73E8 آبی اصلی');
    expect(fromForm({ ...form, pillars: ' آموزش \n\nنتیجه\n' })).toEqual({ ok: true, sections });
  });

  it('names the first field the API would refuse', () => {
    const form = toForm(sections);
    expect(fromForm({ ...form, colours: 'blue' })).toEqual({ ok: false, field: 'colours' });
    expect(fromForm({ ...form, logo_asset_id: 'logo.png' })).toEqual({
      ok: false,
      field: 'logo_asset_id',
    });
    expect(fromForm({ ...form, tone: 'x'.repeat(5_001) })).toEqual({ ok: false, field: 'tone' });
  });
});

describe('diffSections', () => {
  it('lists only changed fields: text before/after, list items added/removed', () => {
    const after: CoreSections = { ...sections, tone: 'گرم', pillars: ['آموزش', 'اعتماد'] };
    expect(diffSections(sections, after)).toEqual([
      { field: 'tone', kind: 'text', before: 'رسمی', after: 'گرم' },
      { field: 'pillars', kind: 'list', added: ['اعتماد'], removed: ['نتیجه'] },
    ]);
    expect(diffSections(sections, sections)).toEqual([]);
  });
});

describe('stepsFor', () => {
  const version = (status: CoreVersion['status']) => ({ status }) as CoreVersion;
  it('offers approve on drafts and rollback on retired versions to managers only', () => {
    expect(stepsFor(version('draft'), true)).toEqual(['approve']);
    expect(stepsFor(version('retired'), true)).toEqual(['rollback']);
    expect(stepsFor(version('approved'), true)).toEqual([]);
    expect(stepsFor(version('draft'), false)).toEqual([]);
  });
});
