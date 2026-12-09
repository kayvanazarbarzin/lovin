import type { Queryable } from '@lavin/events';
import { describe, expect, it } from 'vitest';
import type { ApprovedCore } from './ai-copy.ts';
import {
  BASIC_JUDGES,
  CORE_JUDGES,
  overall,
  type CheckResult,
  type JudgeInput,
} from './brandguard-judges.ts';
import type { CoreSections } from './core-sections.ts';

const SECTIONS = {
  audience: 'مدیران فروش',
  value_proposition: 'CRM فارسی',
  personality: 'صمیمی',
  tone: 'رسمی و گرم',
  key_messages: ['لاوین CRM فارسی است.'],
  pillars: [],
  colours: [],
  logo_asset_id: null,
  words: { allowed: [], forbidden: ['ارزان'] },
  ctas: ['همین امروز دمو بگیرید'],
  legal_requirements: ['شرایط و ضوابط در سایت'],
  red_lines: ['رقیب الف'],
  sources: [],
} as unknown as CoreSections;
const core: ApprovedCore = { id: 'core', number: 1, sections: SECTIONS };
const noDatabase = {
  query: () => Promise.reject(new Error('no database in unit tests')),
} as unknown as Queryable;

async function judge(text: string) {
  const input: JudgeInput = {
    db: noDatabase,
    tenantId: 't',
    businessUnitId: 'u',
    body: { blocks: [{ type: 'paragraph', dir: 'auto', text, asset_id: null }] },
    core,
  };
  const judges = [...CORE_JUDGES, ...BASIC_JUDGES];
  const checks = await Promise.all(judges.map((item) => item.judge(input)));
  return new Map(checks.map((check) => [check.key, check]));
}

const CLEAN = 'لاوین CRM فارسی است. همین امروز دمو بگیرید. شرایط و ضوابط در سایت';

describe('brandguard judges', () => {
  it('passes a clean text', async () => {
    const checks = await judge(CLEAN);
    expect([...checks.values()].every((check) => check.status === 'pass')).toBe(true);
    expect(overall([...checks.values()])).toBe('pass');
  });

  it('fails a forbidden word (normalized, ZWNJ ignored) and a red line, with reasons', async () => {
    const checks = await judge(`${CLEAN} لاوین ارزان‌ است و بهتر از رقیب الف`);
    expect(checks.get('forbidden_words')).toEqual({
      key: 'forbidden_words',
      status: 'fail',
      reasons: [{ code: 'forbidden_word', detail: 'ارزان' }],
    });
    expect(checks.get('red_lines')?.reasons).toEqual([{ code: 'red_line', detail: 'رقیب الف' }]);
    expect(overall([...checks.values()])).toBe('fail');
  });

  it('fails missing legal text and warns on no CTA and uncited claims', async () => {
    const checks = await judge('لاوین فروش را ۵۰٪ بیشتر می‌کند.');
    expect(checks.get('legal_text')).toMatchObject({
      status: 'fail',
      reasons: [{ code: 'legal_text_missing', detail: 'شرایط و ضوابط در سایت' }],
    });
    expect(checks.get('cta')).toMatchObject({
      status: 'warn',
      reasons: [{ code: 'no_brand_cta' }],
    });
    expect(checks.get('claims')?.status).toBe('warn');
    expect(checks.get('claims')?.reasons[0]?.code).toBe('uncited_claim');
  });

  it('overall is the worst check', () => {
    const check = (status: CheckResult['status']): CheckResult => ({
      key: status,
      status,
      reasons: [],
    });
    expect(overall([])).toBe('pass');
    expect(overall([check('pass'), check('warn')])).toBe('warn');
    expect(overall([check('warn'), check('fail'), check('pass')])).toBe('fail');
  });
});
