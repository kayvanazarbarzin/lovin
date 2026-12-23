// An HTML-only mail keeps a readable body: mailparser turns its HTML into text through
// html-to-text → htmlparser2 → domutils, which runs on domutils 4 by a pnpm override (T-601).
import { simpleParser } from 'mailparser';
import { describe, expect, it } from 'vitest';
import { toInbound } from './store.ts';

const HTML_ONLY = [
  'From: Customer <Customer@Example.test>',
  'To: support@example.test',
  'Subject: =?UTF-8?B?2LPZhNin2YU=?=',
  'Message-ID: <html-only@example.test>',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<html><body><h1>سلام</h1><p>سفارش <b>۱۲۳</b> <a href="https://example.test/o/123">پیگیری</a></p>',
  '<ul><li>یک</li><li>دو</li></ul></body></html>',
  '',
].join('\r\n');

describe('T-601: inbound HTML-only mail', () => {
  it('stores the text of the HTML body', async () => {
    const mail = toInbound(await simpleParser(HTML_ONLY), 'fallback');
    expect(mail).toMatchObject({
      externalId: '<html-only@example.test>',
      from: 'customer@example.test',
      subject: 'سلام',
      text: 'سلام\n\nسفارش ۱۲۳ پیگیری [https://example.test/o/123]\n\n * یک\n * دو',
    });
  });
});
