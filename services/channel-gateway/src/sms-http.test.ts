// T-531 admin-defined SMS panels without a network: each preset renders the request its vendor
// documents (method, URL, headers, body types), answers are read by case-insensitive paths, dates and
// numbers are normalised, and a received SMS becomes an E.164 message with a stable id.
import { SMS_PRESETS } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { recipientFor, renderRequest, smsMessage, textAt, unixSeconds } from './index.ts';

const values = {
  api_key: 'KEY',
  username: 'lavin',
  password: 'PASS',
  line: '30001234',
  to: '09121234567',
  text: 'سلام & خوش آمدید',
  ref: 'ref-1',
  cursor: '17',
};
const bodyOf = (rendered: { body?: { text: string } }) => JSON.parse(rendered.body?.text ?? 'null');

describe('SMS panel presets render their documented requests', () => {
  it('SMS.ir: JSON with a numeric line and the number in an array, key in X-API-KEY', () => {
    const sent = renderRequest(SMS_PRESETS.smsir.template.send, values);
    expect(sent).toMatchObject({
      method: 'POST',
      url: 'https://api.sms.ir/v1/send/bulk',
      headers: { 'X-API-KEY': 'KEY', 'content-type': 'application/json' },
    });
    expect(bodyOf(sent)).toEqual({
      lineNumber: 30001234,
      messageText: values.text,
      mobiles: ['09121234567'],
    });
  });

  it('payamak-panel (Melipayamak, FaraPayamak): a form with the login, line and text', () => {
    const sent = renderRequest(SMS_PRESETS.payamak_panel.template.send, values);
    expect(sent.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(sent.body?.text))).toEqual({
      username: 'lavin',
      password: 'PASS',
      to: '09121234567',
      from: '30001234',
      text: values.text,
      isflash: 'false',
    });
  });

  it('Ghasedak and Iran Payamak carry the send reference; polling URLs are encoded', () => {
    const ghasedak = SMS_PRESETS.ghasedak.template;
    expect(bodyOf(renderRequest(ghasedak.send, values))).toMatchObject({
      clientReferenceId: 'ref-1',
      receptor: '09121234567',
    });
    if (ghasedak.inbound.mode !== 'polling') throw new Error('ghasedak polls');
    expect(renderRequest(ghasedak.inbound.request, values).url).toBe(
      'https://gateway.ghasedak.me/rest/api/v1/WebService/GetReceivedSmses?LineNumber=30001234&IsRead=0',
    );
    const iran = renderRequest(SMS_PRESETS.iranpayamak.template.send, values);
    expect(iran.headers).toMatchObject({ 'Api-Key': 'KEY', 'Idempotency-Key': 'ref-1' });
    expect(bodyOf(iran)).toMatchObject({ recipients: ['09121234567'], number_format: 'english' });
  });

  it('IPPanel reads the inbox after the cursor, as a number', () => {
    const inbound = SMS_PRESETS.ippanel.template.inbound;
    if (inbound.mode !== 'polling') throw new Error('ippanel polls');
    expect(bodyOf(renderRequest(inbound.request, values))).toEqual({
      page: 1,
      per_page: 100,
      filters: { from_id: 17 },
    });
  });

  it('URL values are encoded and a header value cannot break the line', () => {
    const request = { method: 'GET' as const, url: 'https://panel.test/s?to={to}&t={text}' };
    expect(renderRequest(request, values).url).toBe(
      `https://panel.test/s?to=09121234567&t=${encodeURIComponent(values.text)}`,
    );
    const header = { ...request, headers: { 'X-Key': '{api_key}' } };
    expect(() => renderRequest(header, { ...values, api_key: 'a\r\nHost: x' })).toThrow();
  });
});

describe('answers, numbers and received SMS', () => {
  it('reads answer values whatever the key casing', () => {
    const ghasedak = { IsSuccess: true, Data: { MessageId: '2387933' } };
    expect(textAt(ghasedak, 'isSuccess')).toBe('true');
    expect(textAt(ghasedak, 'data.messageId')).toBe('2387933');
    expect(textAt({ data: { messageIds: [86522023] } }, 'data.messageIds.0')).toBe('86522023');
    expect(textAt({ data: null }, 'data.id')).toBeNull();
  });

  it('formats the recipient and reads dates in seconds, milliseconds or Iran time', () => {
    expect(recipientFor('+989121234567', 'national')).toBe('09121234567');
    expect(recipientFor('+989121234567', 'international')).toBe('989121234567');
    expect(recipientFor('+989121234567', 'e164')).toBe('+989121234567');
    expect(unixSeconds(1_765_000_000)).toBe(1_765_000_000);
    expect(unixSeconds(1_765_000_000_123)).toBe(1_765_000_000);
    expect(unixSeconds('2026-07-29T10:30:00')).toBe(Date.parse('2026-07-29T07:00:00Z') / 1000);
    expect(unixSeconds('2023-02-14T16:15:53+03:30')).toBe(
      Date.parse('2023-02-14T12:45:53Z') / 1000,
    );
    expect(unixSeconds('soon', 5_000)).toBe(5);
  });

  it('an SMS from 912… is +98912…; a named sender is ignored; no id → a stable hash', () => {
    const sms = { from: '9121234567', text: 'سلام', id: null, to: '30001234', date: 1 };
    const first = smsMessage(sms, 100);
    expect(first).toMatchObject({ chatId: '+989121234567', senderId: '+989121234567' });
    expect(smsMessage(sms, 100)?.externalId).toBe(first?.externalId);
    expect(smsMessage(sms, 101)?.externalId).not.toBe(first?.externalId);
    expect(smsMessage({ ...sms, id: '42' }, 100)?.externalId).toBe('id:42');
    expect(smsMessage({ ...sms, from: 'Bank' }, 100)).toBeNull();
  });
});
