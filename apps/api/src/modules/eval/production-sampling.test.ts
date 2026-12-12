import { describe, expect, it } from 'vitest';
import { pickSamples, redactSample } from './production-sampling.ts';

const call = (
  channel: string,
  purpose: string | null = 'ai.reply',
  team: string | null = null,
) => ({
  channel,
  purpose,
  team_id: team,
});

describe('pickSamples', () => {
  it('lets the first matching rule decide, within its daily maximum', () => {
    const rules = [
      { channel: 'app', rate: 1, daily_max: 2 },
      { purpose: 'ai.reply', rate: 1, daily_max: 10 },
    ];
    const calls = [
      call('app'),
      call('app'),
      call('app'),
      call('telegram'),
      call('bale', 'ai.agent'),
    ];
    const picked = pickSamples(calls, { rules, today: [0, 0], random: () => 0.5 });
    expect(picked.map((item) => item.channel)).toEqual(['app', 'app', 'telegram']);
  });

  it('counts the samples already taken today and samples by rate', () => {
    const rules = [{ channel: 'app', rate: 0.5, daily_max: 3 }];
    const draws = [0.1, 0.9, 0.2, 0.3];
    const random = () => draws.shift() ?? 1;
    const calls = [call('app'), call('app'), call('app'), call('app')];
    expect(pickSamples(calls, { rules, today: [1], random })).toHaveLength(2);
  });
});

describe('redactSample', () => {
  const pii = [
    '09121234567',
    '۰۹۱۲۱۲۳۴۵۶۷',
    '+98 912 123 4567',
    '0013542419',
    '۰۰۱۳۵۴۲۴۱۹',
    '6037991234567893',
    '6037-9912-3456-7893',
    'ali.rezaei@example.com',
    'IR820540102680020817909002',
    '0101234567001',
  ];

  it('keeps none of the fixture PII and leaves ordinary text alone', () => {
    const text = `سلام، شماره من ${pii.join(' و ')} است. سفارش ۳ عدد در ۱۴۰۳/۰۵/۱۲`;
    const redacted = redactSample(text);
    for (const value of pii) expect(redacted).not.toContain(value);
    expect(redacted).toContain('سفارش ۳ عدد در ۱۴۰۳/۰۵/۱۲');
  });
});
