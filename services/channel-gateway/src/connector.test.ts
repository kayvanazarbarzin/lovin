import { describe, expect, it } from 'vitest';
import { botConnector, requireCapability, UnsupportedCapabilityError } from './index.ts';

const bale = botConnector({ provider: 'bale', token: '1:x', baseUrl: 'http://127.0.0.1:9' });
const telegram = botConnector({ provider: 'telegram', token: '1:x' });
const verified = { verified_at: '2026-12-01T00:00:00Z' };

describe('ChannelConnector capabilities', () => {
  it('a capability is on only when the driver offers it and the account verified it', () => {
    expect(() => requireCapability(bale, { text: verified }, 'text')).not.toThrow();
    expect(() => requireCapability(bale, { text: { supported: true } }, 'text')).toThrow(
      UnsupportedCapabilityError,
    );
    expect(() => requireCapability(bale, {}, 'text')).toThrow('UNSUPPORTED_CAPABILITY: text');
    expect(() => requireCapability(bale, { media: { supported: true } }, 'media')).toThrow(
      UnsupportedCapabilityError,
    );
  });

  it('capabilities a driver does not offer answer UNSUPPORTED_CAPABILITY even if marked', () => {
    expect(() => requireCapability(bale, { keyboard: verified }, 'keyboard')).toThrow(
      UnsupportedCapabilityError,
    );
    expect(telegram.listCapabilities()).toEqual(['text', 'media', 'webhook', 'channel_post']);
  });
});
