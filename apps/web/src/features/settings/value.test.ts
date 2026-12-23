import { translator } from '@lavin/i18n';
import { CATALOG } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { displayValue, draftOf, groupTitle, parseDraft } from './value.ts';

describe('setting editor values', () => {
  it('parses each value type from form text', () => {
    expect(parseDraft('int', '۴۲')).toEqual({ ok: true, value: 42 });
    expect(parseDraft('int', '4.2')).toEqual({ ok: false, error: 'int' });
    expect(parseDraft('bool', 'true')).toEqual({ ok: true, value: true });
    expect(parseDraft('bool', 'false')).toEqual({ ok: true, value: false });
    expect(parseDraft('json', '{"a": [1]}')).toEqual({ ok: true, value: { a: [1] } });
    expect(parseDraft('json', '{a}')).toEqual({ ok: false, error: 'json' });
    expect(parseDraft('url', ' https://x.test ')).toEqual({ ok: true, value: 'https://x.test' });
    expect(parseDraft('duration', 'PT۴H')).toEqual({ ok: true, value: 'PT4H' });
    expect(parseDraft('enum', '')).toEqual({ ok: false, error: 'required' });
  });

  it('normalizes Persian text input', () => {
    expect(parseDraft('string', ' كيك ')).toEqual({ ok: true, value: 'کیک' });
  });

  it('starts the editor from the active value; secrets always start empty', () => {
    expect(draftOf({ value_type: 'json', value: { a: 1 } })).toBe('{\n  "a": 1\n}');
    expect(draftOf({ value_type: 'int', value: 5 })).toBe('5');
    expect(draftOf({ value_type: 'url', value: null })).toBe('');
    expect(draftOf({ value_type: 'secret_ref', value: 'hmac:abc' })).toBe('');
  });

  it('has a title for every group of the catalog and keeps an unknown one', () => {
    const t = translator('fa');
    const names = new Set(CATALOG.map((item) => item.key.split('.')[0] ?? ''));
    expect([...names].filter((name) => groupTitle(name, t) === name)).toEqual([]);
    expect(groupTitle('org', t)).toBe('سازمان');
    expect(groupTitle('acme', t)).toBe('acme');
  });

  it('shortens long values for tables', () => {
    expect(displayValue(null)).toBe('—');
    expect(displayValue({ a: 'x'.repeat(100) }, 10)).toBe('{"a":"xxx…');
    expect(displayValue('fa')).toBe('fa');
  });
});
