import { describe, expect, it } from 'vitest';
import { parseNumbered } from './lines.ts';

describe('parseNumbered', () => {
  it('returns the lines in input order, whatever order and separator the model used', () => {
    expect(parseNumbered('2) Goodbye\n1| Hello there\n', 2)).toEqual(['Hello there', 'Goodbye']);
  });

  it('reads Persian and Arabic-Indic digits and skips lines without a number', () => {
    expect(parseNumbered('ترجمه:\n۱| سلام\n٢: خداحافظ', 2)).toEqual(['سلام', 'خداحافظ']);
  });

  it('refuses an answer with a missing, repeated or extra number', () => {
    expect(parseNumbered('1| a', 2)).toBeNull();
    expect(parseNumbered('1| a\n1| b', 2)).toBeNull();
    expect(parseNumbered('1| a\n2| b\n3| c', 2)).toBeNull();
    expect(parseNumbered('1| a\n2|   ', 2)).toBeNull();
  });
});
