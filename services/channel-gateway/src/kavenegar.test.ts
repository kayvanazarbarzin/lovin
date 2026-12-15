// T-531 Kavenegar connector without a network: offered capabilities, refusals, the stable
// localid and the inbox entry → inbound message mapping; stored credentials are validated.
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { kavenegarConnector, localIdOf, parseKavenegarCredentials } from './index.ts';

const credentials = { api_key: randomBytes(16).toString('hex'), line_number: '2000660110' };
const connector = kavenegarConnector({ credentials, baseUrl: 'http://127.0.0.1:9/v1' });

describe('kavenegar connector', () => {
  it('offers text and polling only; media is refused and no inbound request is accepted', async () => {
    expect(connector.listCapabilities()).toEqual(['text', 'polling']);
    await expect(
      connector.sendMedia({
        to: '+989121234567',
        file: { name: 'a', contentType: 'text/plain', content: Buffer.from('a') },
      }),
    ).rejects.toThrow('UNSUPPORTED_CAPABILITY: media');
    expect(connector.verifyInbound({}, 'anything')).toBe(false);
  });

  it('derives the same safe-integer localid from the same idempotency key', () => {
    const clientMsgId = randomUUID();
    expect(localIdOf(clientMsgId)).toBe(localIdOf(clientMsgId));
    expect(localIdOf(clientMsgId)).not.toBe(localIdOf(randomUUID()));
    expect(Number.isSafeInteger(localIdOf(clientMsgId))).toBe(true);
  });

  it('maps an inbox entry to a message from the E.164 sender; malformed entries are null', () => {
    const entry = { messageid: 42, message: 'سلام', sender: '۰۹۱۲۱۲۳۴۵۶۷', receptor: '2000660110' };
    expect(connector.receive({ ...entry, date: 1_765_000_000 })).toEqual({
      chatId: '+989121234567',
      externalId: '42',
      senderId: '+989121234567',
      text: 'سلام',
      attachments: [],
      date: 1_765_000_000,
    });
    expect(connector.receive({ messageid: 'x' })).toBeNull();
  });

  it('accepts only a path-safe key and a numeric line', () => {
    expect(parseKavenegarCredentials(JSON.stringify(credentials))).toEqual(credentials);
    const bad = { ...credentials, api_key: '../../account/info.json?x' };
    expect(parseKavenegarCredentials(JSON.stringify(bad))).toBeNull();
    const badLine = { ...credentials, line_number: 'x1' };
    expect(parseKavenegarCredentials(JSON.stringify(badLine))).toBeNull();
    expect(parseKavenegarCredentials('not json')).toBeNull();
  });
});
