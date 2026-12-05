import { describe, expect, it } from 'vitest';
import { maskPii } from './pii.ts';
import { redactLogObject } from './redact.ts';

describe('maskPii', () => {
  it.each([
    ['تماس: 09121234567', 'phone', '09121234567'],
    ['شماره ۰۹۱۲ ۱۲۳ ۴۵۶۷ است', 'phone', '۰۹۱۲ ۱۲۳ ۴۵۶۷'],
    ['+98 912 123 4567', 'phone', '+98 912 123 4567'],
    ['تلفن دفتر 021-12345678', 'phone', '021-12345678'],
    ['کد ملی ۰۰۸۴۵۷۵۹۴۸', 'national_id', '۰۰۸۴۵۷۵۹۴۸'],
    ['card 6037-9975-9940-5215 ok', 'card', '6037-9975-9940-5215'],
    ['mail ali.rezaei@example.ir now', 'email', 'ali.rezaei@example.ir'],
  ])('masks %s as %s', (text, kind, value) => {
    const result = maskPii(text);
    expect(result.found).toEqual([kind]);
    const masked = '*'.repeat([...value].length - 4) + value.slice(-4);
    expect(result.text).toBe(text.replace(value, masked));
  });

  it.each([
    'سفارش ۱۲۳ ساعت ۸ تا ۱۷',
    '1234567890', // fails the national id checksum
    '6037-9975-9940-5214', // fails Luhn
    'id 4f1c2a10-9b3e-4d5f-8a6b-091212345678',
    'version 2026.12.05',
  ])('leaves %s alone', (text) => {
    expect(maskPii(text)).toEqual({ text, found: [] });
  });

  it('masks only the asked kinds', () => {
    const result = maskPii('09121234567 ali@example.com', ['email']);
    expect(result.text).toBe('09121234567 ***********.com');
  });
});

it('the log redactor masks PII inside any string', () => {
  const redacted = redactLogObject({ msg: 'sent to 09121234567', nested: { to: 'a@b.co' } });
  expect(JSON.stringify(redacted)).not.toMatch(/09121234567|a@b\.co/);
});
