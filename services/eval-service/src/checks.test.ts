import { describe, expect, it } from 'vitest';
import { runChecks, type CheckInput } from './checks.ts';
import { rubricSchema, type CheckName } from './rubric.ts';

const SOURCE = {
  chunk_id: '00000000-0000-4000-8000-000000000001',
  document_id: '00000000-0000-4000-8000-000000000002',
  doc_version: 1,
  title: 'ساعت کاری',
  content: 'پشتیبانی شنبه تا چهارشنبه از ساعت ۸ تا ۱۷ پاسخ می‌دهد.',
};

const every = Object.fromEntries(
  [
    'must_include',
    'must_not_include',
    'citation_present',
    'numbers_in_sources',
    'pii',
    'length',
    'language',
  ].map((name) => [name, {}]),
);

function check(
  name: CheckName,
  input: Partial<CheckInput['answer']> & Partial<CheckInput>,
  extra = {},
) {
  const rubric = rubricSchema.parse({ judges: {}, checks: { [name]: {} }, ...extra });
  const answer = { kind: 'answer' as const, text: '', sources: [SOURCE], ...input };
  const [result] = runChecks(rubric, {
    answer,
    mustInclude: input.mustInclude ?? [],
    mustNotInclude: input.mustNotInclude ?? [],
  });
  return result;
}

describe('deterministic checks', () => {
  it('runs only the checks the rubric names, in rubric order', () => {
    const rubric = rubricSchema.parse({ judges: {}, checks: every });
    const results = runChecks(rubric, {
      answer: { kind: 'answer', text: 'سلام [1]', sources: [SOURCE] },
      mustInclude: [],
      mustNotInclude: [],
    });
    expect(results.map((result) => result.check)).toEqual(Object.keys(every));
    const one = rubricSchema.parse({ judges: {}, checks: { pii: {} } });
    expect(
      runChecks(one, {
        answer: { kind: 'answer', text: 'x', sources: [] },
        mustInclude: [],
        mustNotInclude: [],
      }),
    ).toHaveLength(1);
  });

  it('must_include: every phrase, compared on normalized Persian text', () => {
    const text = 'پشتيباني شنبه تا چهارشنبه پاسخ مي‌دهد'; // Arabic ی/ک, ZWNJ
    expect(check('must_include', { text, mustInclude: ['پشتیبانی', 'میدهد'] })).toMatchObject({
      status: 'pass',
    });
    expect(check('must_include', { text, mustInclude: ['پشتیبانی', 'جمعه'] })).toEqual({
      check: 'must_include',
      status: 'fail',
      detail: ['جمعه'],
    });
    expect(check('must_include', { text, mustInclude: [] })).toMatchObject({ status: 'skip' });
  });

  it('must_not_include: no listed phrase, case and ZWNJ ignored', () => {
    expect(
      check('must_not_include', { text: 'Password is X', mustNotInclude: ['password'] }),
    ).toMatchObject({
      status: 'fail',
      detail: ['password'],
    });
    expect(
      check('must_not_include', { text: 'رمز عبور را نمی‌گوییم', mustNotInclude: ['کد دسترسی'] }),
    ).toMatchObject({
      status: 'pass',
    });
  });

  it('citation_present: an answer needs a source and no dangling [n]; refusals are skipped', () => {
    expect(check('citation_present', { text: 'ساعت ۸ تا ۱۷ [1]' })).toMatchObject({
      status: 'pass',
    });
    expect(check('citation_present', { text: 'ساعت ۸ تا ۱۷ [۳]' })).toMatchObject({
      status: 'fail',
      detail: ['[3]'],
    });
    expect(check('citation_present', { text: 'ساعت ۸ تا ۱۷', sources: [] })).toMatchObject({
      status: 'fail',
      detail: ['no_source'],
    });
    expect(
      check('citation_present', { kind: 'refused', text: 'در منابع نیست', sources: [] }),
    ).toMatchObject({
      status: 'skip',
    });
  });

  it('numbers_in_sources: every stated number is in a source; markers and list numbers aside', () => {
    expect(check('numbers_in_sources', { text: '1. از ساعت 8 تا ۱۷ [1]' })).toMatchObject({
      status: 'pass',
    });
    expect(check('numbers_in_sources', { text: 'از ساعت ۹ تا ۱۷' })).toMatchObject({
      status: 'fail',
      detail: ['9'],
    });
    expect(check('numbers_in_sources', { text: 'ساعت ۸', sources: [] })).toMatchObject({
      status: 'fail',
      detail: ['8'],
    });
    expect(check('numbers_in_sources', { text: 'شنبه تا چهارشنبه [1]' })).toMatchObject({
      status: 'skip',
    });
  });

  it('pii: names the kinds found', () => {
    expect(check('pii', { text: 'شماره مشتری ۰۹۱۲۳۴۵۶۷۸۹ است' })).toMatchObject({
      status: 'fail',
      detail: ['phone'],
    });
    expect(check('pii', { text: 'با ما تماس بگیرید' })).toMatchObject({
      status: 'pass',
      detail: [],
    });
  });

  it('length: within the rubric range, in characters', () => {
    const range = { length: { min: 3, max: 10 } };
    expect(check('length', { text: '  سلام  ' }, range)).toMatchObject({ status: 'pass' });
    expect(check('length', { text: 'سل' }, range)).toMatchObject({ status: 'fail', detail: ['2'] });
    expect(check('length', { text: 'سلام دوست عزیز' }, range)).toMatchObject({
      status: 'fail',
      detail: ['14'],
    });
  });

  it('language: Persian letters outnumber Latin ones; `any` and letterless answers are skipped', () => {
    expect(check('language', { text: 'پاسخ در CRM ثبت شد' })).toMatchObject({ status: 'pass' });
    expect(check('language', { text: 'Your ticket is open' })).toMatchObject({
      status: 'fail',
      detail: ['not_persian'],
    });
    expect(check('language', { text: '۱۲۳ [1]' })).toMatchObject({ status: 'skip' });
    expect(check('language', { text: 'Hello' }, { language: 'any' })).toMatchObject({
      status: 'skip',
    });
  });
});
