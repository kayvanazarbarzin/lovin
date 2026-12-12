import { describe, expect, it } from 'vitest';
import { after, messageText, steps } from './nurture-steps.ts';

const account = '00000000-0000-4000-8000-000000000001';

describe('nurture steps', () => {
  it('accepts forward branches only', () => {
    const branch = (then: number) => [
      { type: 'wait', hours: 1 },
      { type: 'branch', event: 'link_clicked', within_hours: 2, then, else: 3 },
      { type: 'exit' },
    ];
    expect(steps.safeParse(branch(2)).success).toBe(true);
    expect(steps.safeParse(branch(1)).success).toBe(false);
    expect(steps.safeParse(branch(4)).success).toBe(false);
    expect(steps.safeParse([]).success).toBe(false);
  });

  it('puts the tracked link into the text', () => {
    const send = {
      type: 'send' as const,
      channel: 'email' as const,
      account_id: account,
      text: 'سلام {{link}}',
      link_code: 'AbCd1234',
    };
    expect(messageText({ step: send, base: 'https://x.ir', enrollmentId: 'e1' })).toBe(
      'سلام https://x.ir/l/AbCd1234?nurture=e1',
    );
    expect(
      messageText({ step: { ...send, text: 'سلام' }, base: 'https://x.ir', enrollmentId: 'e1' }),
    ).toBe('سلام\nhttps://x.ir/l/AbCd1234?nurture=e1');
    expect(after(new Date('2027-01-01T00:00:00Z'), 25).toISOString()).toBe(
      '2027-01-02T01:00:00.000Z',
    );
  });
});
