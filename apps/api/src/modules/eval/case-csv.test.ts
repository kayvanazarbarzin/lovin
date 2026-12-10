import { describe, expect, it } from 'vitest';
import { readCaseCsv } from './case-csv.ts';
import { finishCases, caseInput } from './cases.ts';

const HEADER = 'key,category,input,expected,failure_signals,must_include,must_not_include,weight';

describe('golden-set CSV', () => {
  it('reads single-turn cases with lists, Persian digits in the weight and default keys', () => {
    const csv = [
      'category,input,expected,must_include,weight',
      'قیمت,"قیمت پکیج طلایی چند است؟","قیمت را از منبع بگوید","تومان | پکیج",۲٫۵',
      'ارسال,زمان ارسال؟,بگوید سه روز کاری,,',
    ].join('\r\n');
    const read = readCaseCsv(csv);
    expect(read.issues).toEqual([]);
    expect(read.cases).toHaveLength(2);
    expect(read.cases[0]).toMatchObject({
      key: '1',
      category: 'قیمت',
      turns: [{ role: 'user', content: 'قیمت پکیج طلایی چند است؟' }],
      must_include: ['تومان', 'پکیج'],
      must_not_include: [],
      weight: 2.5,
    });
    expect(read.cases[1]).toMatchObject({ key: '2', weight: 1, failure_signals: [] });
  });

  it('names the row and column of every problem and returns no cases', () => {
    const csv = [
      HEADER,
      'a,قیمت,سلام,پاسخ,,,,1',
      'b,قیمت,سلام,,,,,1',
      'c,قیمت,سلام,پاسخ,,,,صفر',
      'a,قیمت,سلام,پاسخ,,,,1',
    ].join('\n');
    expect(readCaseCsv(csv)).toEqual({
      cases: [],
      issues: [
        { line: 3, column: 'expected', code: 'required' },
        { line: 4, column: 'weight', code: 'invalid' },
      ],
    });
    const duplicate = [HEADER, 'a,x,y,z,,,,1', 'a,x,y,z,,,,1'].join('\n');
    expect(readCaseCsv(duplicate).issues).toEqual([
      { line: 3, column: 'key', code: 'duplicate_key' },
    ]);
  });

  it('refuses a broken header, an unterminated quote and an empty file', () => {
    expect(readCaseCsv('category,question\nx,y').issues).toEqual([
      { line: 1, column: 'question', code: 'unknown_column' },
      { line: 1, column: 'input', code: 'missing_column' },
      { line: 1, column: 'expected', code: 'missing_column' },
    ]);
    expect(readCaseCsv(`${HEADER}\na,x,"y,z,,,,1`).issues).toEqual([
      { line: 2, column: '', code: 'invalid_csv' },
    ]);
    expect(readCaseCsv(HEADER).issues).toEqual([{ line: 2, column: '', code: 'no_rows' }]);
  });
});

describe('golden-set cases', () => {
  it('needs the conversation to end with the user and normalizes only the category', () => {
    const ending = caseInput.safeParse({
      category: 'x',
      turns: [{ role: 'assistant', content: 'سلام' }],
      expected: 'y',
    });
    expect(ending.success).toBe(false);
    const parsed = caseInput.parse({
      category: 'پيگيري',
      turns: [{ role: 'user', content: 'كد ۱۲' }],
      expected: 'y',
    });
    const [only] = finishCases([parsed]).cases;
    expect(only?.category).toBe('پیگیری');
    expect(only?.turns[0]?.content).toBe('كد ۱۲');
  });
});
