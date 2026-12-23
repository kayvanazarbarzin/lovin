import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { callText, contactItemText, type DialedCall } from './timeline-text.ts';

const fa = translator('fa');

describe('what a timeline says about a dialed call', () => {
  const said = (item: DialedCall) => callText(item, fa, 'fa');

  it('names the status of the request (T-605)', () => {
    expect(said({ state: 'sent' })).toBe('شماره‌گیری شد');
    expect(said({ state: 'requested' })).toBe('در انتظار');
    expect(said({ state: 'toString' })).toBeNull();
    expect(said({})).toBeNull();
  });

  it('says how an ended call went and how long the talk was (T-608)', () => {
    const sent = { state: 'sent' };
    expect(said({ ...sent, outcome: 'answered', duration_seconds: 192 })).toBe(
      'مشتری پاسخ داد · ۳ دقیقه و ۱۲ ثانیه',
    );
    expect(said({ ...sent, outcome: 'answered', duration_seconds: 42 })).toBe(
      'مشتری پاسخ داد · ۴۲ ثانیه',
    );
    expect(said({ ...sent, outcome: 'answered' })).toBe('مشتری پاسخ داد');
    expect(said({ ...sent, outcome: 'agent_missed' })).toBe('گوشی کارشناس پاسخ نداد');
    expect(said({ ...sent, outcome: 'toString' })).toBe('شماره‌گیری شد');
  });
});

describe('what the 360 view says (T-609)', () => {
  const said = (type: string, item: DialedCall & { summary?: string }) =>
    contactItemText({ type, ...item }, fa, 'fa');

  it('puts the codes of calls and messages in words', () => {
    expect(said('call', { summary: 'answered' })).toBe('پاسخ داده شد');
    expect(said('call', { summary: 'inbound' })).toBe('ورودی');
    expect(said('message', { summary: 'in' })).toBe('دریافتی');
    expect(said('message', { summary: 'note' })).toBe('یادداشت داخلی');
  });

  it('leaves titles and unknown codes as they are', () => {
    expect(said('task', { summary: 'missed' })).toBe('missed');
    expect(said('case', { summary: 'خرابی دستگاه' })).toBe('خرابی دستگاه');
    expect(said('call', { summary: 'toString' })).toBe('toString');
    expect(said('meeting', {})).toBe('');
  });

  it('says how a call dialed from the contact page went', () => {
    expect(said('call', { state: 'sent', outcome: 'missed' })).toBe('مشتری پاسخ نداد');
    expect(said('call', { state: 'requested' })).toBe('در انتظار');
  });
});
