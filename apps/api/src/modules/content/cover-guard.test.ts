import { describe, expect, it } from 'vitest';
import { fontCheck, logoCheck, logoZone, mergeChecks, paletteCheck } from './cover-guard.ts';

describe('cover brand guard', () => {
  it('passes palette colours in any case and fails the others once each', () => {
    const palette = ['#FFFFFF', '#F97316'];
    expect(paletteCheck(['#ffffff', '#f97316'], palette).status).toBe('pass');
    expect(paletteCheck(['#ffffff', '#FF00FF', '#ff00ff'], palette)).toEqual({
      key: 'palette',
      status: 'fail',
      reasons: [{ code: 'off_palette', value: '#ff00ff' }],
    });
    expect(paletteCheck(['#ffffff'], null).status).toBe('warn');
  });

  it('allows the platform font only', () => {
    expect(fontCheck(['Vazirmatn']).status).toBe('pass');
    expect(fontCheck(['Vazirmatn', 'Arial']).reasons).toEqual([
      { code: 'font_not_allowed', value: 'Arial' },
    ]);
  });

  it('fails text that enters the logo corner, only when there is a logo', () => {
    expect(logoZone(1000)).toEqual({ left: 820, top: 0, width: 180, height: 180 });
    const box = { left: 700, top: 100, width: 200, height: 50 };
    const input = { logo: true, boxes: [box], width: 1000, size: 'post' };
    expect(logoCheck(input).reasons).toEqual([{ code: 'text_over_logo', value: 'post' }]);
    expect(logoCheck({ ...input, logo: false }).status).toBe('pass');
    const clear = { ...box, top: 400 };
    expect(logoCheck({ ...input, boxes: [clear] }).status).toBe('pass');
  });

  it('folds checks per key to the worst status with every reason', () => {
    const merged = mergeChecks([
      { key: 'logo_safe_area', status: 'pass', reasons: [] },
      { key: 'logo_safe_area', status: 'fail', reasons: [{ code: 'text_over_logo', value: 'a' }] },
      { key: 'fonts', status: 'pass', reasons: [] },
    ]);
    expect(merged).toEqual([
      {
        key: 'logo_safe_area',
        status: 'fail',
        reasons: [{ code: 'text_over_logo', value: 'a' }],
      },
      { key: 'fonts', status: 'pass', reasons: [] },
    ]);
  });
});
