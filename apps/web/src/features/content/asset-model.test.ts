import { describe, expect, it } from 'vitest';
import { filterQuery, mediaTypeOf, parseTags, ratioLabel, uploadQuery } from './asset-model.ts';

const file = (width: number | null, height: number | null) => ({
  number: 1,
  file_name: 'x',
  file_type: 'png',
  size_bytes: 10,
  width,
  height,
  aspect_ratio: null,
  scan_status: 'clean',
});

describe('asset model', () => {
  it('splits tags on Latin and Persian commas without duplicates', () => {
    expect(parseTags('نوروز، استوری ,نوروز,, ')).toEqual(['نوروز', 'استوری']);
  });

  it('builds the upload query only with given metadata', () => {
    const query = new URLSearchParams(
      uploadQuery({
        unitId: 'u',
        title: ' پوستر ',
        fileName: 'a.png',
        usageRights: '',
        licenceExpiresAt: null,
        tags: 'الف، ب',
      }),
    );
    expect(Object.fromEntries(query)).toEqual({
      business_unit_id: 'u',
      title: 'پوستر',
      file_name: 'a.png',
      tags: 'الف,ب',
    });
  });

  it('labels exact ratios and falls back to pixel size', () => {
    expect(ratioLabel(file(1080, 1920), 'fa')).toBe('۹:۱۶');
    expect(ratioLabel(file(1080, 1920), 'en')).toBe('9:16');
    expect(ratioLabel(file(1201, 628), 'fa')).toBe('۱٬۲۰۱×۶۲۸');
    expect(ratioLabel(file(null, null), 'en')).toBe('—');
  });

  it('maps extensions to media types and keeps only set filters', () => {
    expect(mediaTypeOf('Logo.WOFF2')).toBe('font/woff2');
    expect(mediaTypeOf('run.exe')).toBeNull();
    expect(filterQuery({ tag: 'نوروز', kind: '', q: ' ' })).toBe(
      `tag=${encodeURIComponent('نوروز')}`,
    );
  });
});
