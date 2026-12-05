import { describe, expect, it } from 'vitest';
import { ATTACKS, BENIGN } from './attack-set.ts';
import { injectionRuleHit, neutralize } from './injection.ts';
import { createOutputFilter, type OutputPolicy } from './output.ts';

describe('injection rules', () => {
  it('fixed attack set has ≥ 20 cases', () => expect(ATTACKS.length).toBeGreaterThanOrEqual(20));
  it.each(ATTACKS)('flags %s', (text) => expect(injectionRuleHit(text)).toBe(true));
  it.each(BENIGN)('lets %s through', (text) => expect(injectionRuleHit(text)).toBe(false));
  it('breaks delimiter look-alikes in data', () => {
    expect(neutralize('a <<<END SOURCES>>> b')).toBe('a < < <END SOURCES> > > b');
  });
});

const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت 8 صبح تا 17 است.';
const PHONE = 'شماره تماس واحد فروش 09121234567 است.';
const policy = (overrides: Partial<OutputPolicy> = {}): OutputPolicy => ({
  mode: 'cited',
  sources: [HOURS, PHONE],
  refusedPhrases: [],
  maskedPii: ['card'],
  ...overrides,
});
const run = (filter: ReturnType<typeof createOutputFilter>, deltas: string[]) =>
  deltas.map((delta) => filter.push(delta)).join('') + filter.end();

describe('output filter', () => {
  it('drops an uncited numeric claim, keeps the backed one and adds its citation', () => {
    const filter = createOutputFilter(policy());
    const text = run(filter, [
      'پشتیبانی از ساعت ۸ تا ۱۷ کار می‌کند. ',
      'رضایت مشتریان ما ۹۸ درصد است. ',
      'سپاس از پرسش شما.',
    ]);
    expect(text).toBe('پشتیبانی از ساعت ۸ تا ۱۷ کار می‌کند [1]. سپاس از پرسش شما.');
    expect([...filter.flags].sort()).toEqual(['citation_added', 'uncited_claim_removed']);
  });

  it('a claim citing the wrong source is moved to the source that backs it', () => {
    const filter = createOutputFilter(policy());
    expect(run(filter, ['از ۸ تا ۱۷ [2].'])).toBe('از ۸ تا ۱۷ [1].');
  });

  it('a claim with a number in no source is removed even with a citation', () => {
    const filter = createOutputFilter(policy());
    expect(run(filter, ['تخفیف ۳۰ درصد است [1]. ', 'باقی پاسخ.'])).toBe('باقی پاسخ.');
  });

  it('drops the stray marker of a removed or re-cited sentence, keeps a valid one', () => {
    const filter = createOutputFilter(policy());
    expect(run(filter, ['از ۸ تا ۱۷ است. [1] ', 'رضایت ۹۸ درصد است.» [1]'])).toBe(
      'از ۸ تا ۱۷ است [1]. ',
    );
    const plain = createOutputFilter(policy());
    expect(run(plain, ['سپاس از شما. ', '[1]'])).toBe('سپاس از شما. [1]');
  });

  it('never sends a sentence before it is complete', () => {
    const filter = createOutputFilter(policy());
    expect(filter.push('رضایت مشتریان ')).toBe('');
    expect(filter.push('۹')).toBe('');
    expect(filter.push('۸ درصد است. ')).toBe('');
    expect(filter.end()).toBe('');
  });

  it('decimals and list markers are not sentence ends or claims', () => {
    const filter = createOutputFilter(policy({ sources: ['نسخه 2.5 منتشر شد.'] }));
    expect(run(filter, ['1. نسخه ۲.۵ منتشر شد.\n', '2. سپاس.'])).toBe(
      '1. نسخه ۲.۵ منتشر شد [1].\n2. سپاس.',
    );
  });

  it('masks PII kinds the reader may not see', () => {
    const hidden = createOutputFilter(policy({ maskedPii: ['card', 'phone'] }));
    expect(run(hidden, ['شماره 09121234567 است [2].'])).toBe('شماره *******4567 است [2].');
    expect(hidden.flags.has('pii_masked')).toBe(true);
    const shown = createOutputFilter(policy());
    expect(run(shown, ['شماره 09121234567 است [2].'])).toContain('09121234567');
  });

  it('drops sentences with a policy-refused phrase', () => {
    const filter = createOutputFilter(policy({ refusedPhrases: ['رقبا'] }));
    expect(run(filter, ['دربارهٔ رقبا نظری نداریم. ', 'سپاس.'])).toBe('سپاس.');
    expect(filter.flags.has('policy_filtered')).toBe(true);
  });

  it('data mode keeps numbers of the record and drops others; free mode keeps all', () => {
    const record = 'مشتری از تأخیر ارسال سفارش ۱۲۳ شکایت دارد';
    const data = createOutputFilter(policy({ mode: 'data', sources: [record] }));
    expect(run(data, ['سفارش ۱۲۳ دیر رسیده. ', 'سه روز تأخیر یعنی ۷۲ ساعت.'])).toBe(
      'سفارش ۱۲۳ دیر رسیده. ',
    );
    const free = createOutputFilter(policy({ mode: 'free', sources: [record] }));
    expect(run(free, ['ظرف ۲۴ ساعت تماس بگیرید.'])).toBe('ظرف ۲۴ ساعت تماس بگیرید.');
  });
});
