import { describe, expect, it } from 'vitest';
import type { Block } from './draft-body.ts';
import { diffBlocks, diffWords } from './draft-diff.ts';

const p = (text: string, dir: Block['dir'] = 'auto'): Block => ({
  type: 'paragraph',
  dir,
  text,
  asset_id: null,
});
const h = (text: string): Block => ({ type: 'heading', dir: 'auto', text, asset_id: null });

describe('diffWords', () => {
  it('marks the replaced word and keeps the rest, joining back into both texts', () => {
    const parts = diffWords('فروش ۵ نکته Lavin CRM', 'فروش ۷ نکته Lavin CRM');
    expect(parts).toEqual([
      { op: 'same', text: 'فروش ' },
      { op: 'removed', text: '۵' },
      { op: 'added', text: '۷' },
      { op: 'same', text: ' نکته Lavin CRM' },
    ]);
    const join = (ops: string[]) =>
      parts
        .filter((part) => ops.includes(part.op))
        .map((part) => part.text)
        .join('');
    expect(join(['same', 'removed'])).toBe('فروش ۵ نکته Lavin CRM');
    expect(join(['same', 'added'])).toBe('فروش ۷ نکته Lavin CRM');
  });

  it('shares one cell budget: once spent, changed text falls back to before/after', () => {
    const budget = { cells: 10 };
    expect(diffWords('a b', 'a c', budget)).toHaveLength(3); // 3 × 3 cells spent
    expect(budget.cells).toBe(1);
    expect(diffWords('a b', 'a c', budget)).toEqual([
      { op: 'removed', text: 'a b' },
      { op: 'added', text: 'a c' },
    ]);
  });

  it('handles empty sides', () => {
    expect(diffWords('', 'سلام')).toEqual([{ op: 'added', text: 'سلام' }]);
    expect(diffWords('سلام', '')).toEqual([{ op: 'removed', text: 'سلام' }]);
    expect(diffWords('', '')).toEqual([]);
  });
});

describe('diffBlocks', () => {
  it('reports same, changed (with words), removed and added blocks in order', () => {
    const before = [h('عنوان'), p('بند یک'), p('بند دو'), p('حذف می‌شود')];
    const after = [h('عنوان'), p('بند یک تازه'), p('بند دو'), h('تیتر نو')];
    const diff = diffBlocks(before, after);
    expect(diff.map((item) => item.op)).toEqual(['same', 'changed', 'same', 'removed', 'added']);
    const changed = diff[1];
    expect(changed?.op === 'changed' && changed.words).toEqual([
      { op: 'same', text: 'بند یک' },
      { op: 'added', text: ' تازه' },
    ]);
  });

  it('a direction change alone is a change with identical words', () => {
    const [only] = diffBlocks([p('Hello', 'auto')], [p('Hello', 'ltr')]);
    expect(only).toMatchObject({ op: 'changed', words: [{ op: 'same', text: 'Hello' }] });
  });

  it('identical versions are all same', () => {
    const blocks = [h('a'), p('b')];
    expect(diffBlocks(blocks, blocks).every((item) => item.op === 'same')).toBe(true);
  });
});
