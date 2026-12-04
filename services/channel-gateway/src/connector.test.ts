import { describe, expect, it } from 'vitest';
import { baleConnector, requireCapability, UnsupportedCapabilityError } from './index.ts';

const bale = baleConnector({ token: '1:x', baseUrl: 'http://127.0.0.1:9' });
const verified = { verified_at: '2026-12-01T00:00:00Z' };

describe('ChannelConnector capabilities', () => {
  it('a capability is on only when the driver offers it and the account verified it', () => {
    expect(() => requireCapability(bale, { text: verified }, 'text')).not.toThrow();
    expect(() => requireCapability(bale, { text: { supported: true } }, 'text')).toThrow(
      UnsupportedCapabilityError,
    );
    expect(() => requireCapability(bale, {}, 'text')).toThrow('UNSUPPORTED_CAPABILITY: text');
    expect(() => requireCapability(bale, { channel_post: verified }, 'channel_post')).toThrow(
      UnsupportedCapabilityError,
    );
  });

  it('methods a driver does not offer answer UNSUPPORTED_CAPABILITY, not a fake success', () => {
    const file = { name: 'a.png', contentType: 'image/png', content: Buffer.from('') };
    expect(() => bale.sendMedia({ to: '1', file })).toThrow(UnsupportedCapabilityError);
  });
});
