import { describe, expect, it } from 'vitest';
import type { Asset } from './asset-model.ts';
import {
  canSubmit,
  coverBody,
  isBackground,
  templatesFor,
  type CoverInput,
} from './cover-model.ts';
import type { Template } from './template-model.ts';

const asset = (kind: Asset['kind'], unit = 'u1') =>
  ({ id: `${kind}-${unit}`, kind, business_unit_id: unit }) as Asset;
const template = (id: string, unit: string) => ({ id, business_unit_id: unit }) as Template;
const input: CoverInput = {
  template_id: 't1',
  background_asset_id: 'a1',
  frame_at: 3,
  layers: [
    { role: 'title', text: '  حراج  ' },
    { role: 'subtitle', text: ' ' },
  ],
  logo: true,
  sizes: ['post'],
};

describe('cover model', () => {
  it('takes images and videos as backgrounds', () => {
    const kinds = ['image', 'video', 'audio', 'font', 'file'] as const;
    expect(kinds.map((kind) => isBackground(asset(kind)))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('offers the templates of the background unit only', () => {
    const templates = [template('a', 'u1'), template('b', 'u2')];
    expect(templatesFor(templates, asset('image', 'u2')).map((item) => item.id)).toEqual(['b']);
    expect(templatesFor(templates, undefined)).toEqual([]);
  });

  it('trims layers, drops empty ones and sends the frame time only with a video', () => {
    expect(coverBody(input, asset('image'))).toEqual({
      ...input,
      frame_at: undefined,
      layers: [{ role: 'title', text: 'حراج' }],
    });
    expect(coverBody(input, asset('video')).frame_at).toBe(3);
  });

  it('needs a template, a background, a size and some text', () => {
    expect(canSubmit(input)).toBe(true);
    expect(canSubmit({ ...input, sizes: [] })).toBe(false);
    expect(canSubmit({ ...input, layers: [{ role: 'title', text: ' ' }] })).toBe(false);
    expect(canSubmit({ ...input, template_id: '' })).toBe(false);
  });
});
