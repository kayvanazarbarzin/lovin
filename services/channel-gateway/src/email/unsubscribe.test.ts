import { describe, expect, it } from 'vitest';
import type { EmailAccount } from './account.ts';
import { minuteLimiter } from './unsubscribe-routes.ts';
import { unsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken } from './unsubscribe.ts';

const settings = {
  from: 'sales@lavin.test',
  auth: { type: 'password' as const },
  smtp: { host: 'mail', port: 25, secure: false, user: 'u', password: 'p' },
  imap: { host: 'mail', port: 143, secure: false, user: 'u', password: 'p' },
};
const account: EmailAccount = {
  id: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  alias: 'alias-a',
  settings,
  unsubscribeKey: 'key-a',
  capabilities: {},
};

describe('unsubscribe token', () => {
  it('round-trips the normalized address', () => {
    const token = unsubscribeToken(account, ' Customer@Example.TEST ');
    expect(verifyUnsubscribeToken(account, token)).toBe('customer@example.test');
  });

  it('refuses tampered, foreign and malformed tokens', () => {
    const token = unsubscribeToken(account, 'a@example.test');
    const [, mac] = token.split('.');
    const otherAddress = `${Buffer.from('b@example.test').toString('base64url')}.${mac}`;
    expect(verifyUnsubscribeToken(account, otherAddress)).toBeNull();
    expect(verifyUnsubscribeToken({ ...account, alias: 'alias-b' }, token)).toBeNull();
    expect(verifyUnsubscribeToken({ ...account, unsubscribeKey: 'key-b' }, token)).toBeNull();
    expect(verifyUnsubscribeToken(account, `${token}.x`)).toBeNull();
    expect(verifyUnsubscribeToken(account, 'garbage')).toBeNull();
  });

  it('builds the link on the public ingress', () => {
    const url = new URL(unsubscribeUrl('https://in.lavin.test', account, 'a@example.test'));
    expect(url.pathname).toBe('/api/v1/channels/email/unsubscribe/alias-a');
    expect(verifyUnsubscribeToken(account, url.searchParams.get('t') ?? '')).toBe('a@example.test');
  });
});

describe('minuteLimiter', () => {
  it('allows the limit per key and window, then resets', () => {
    let now = 0;
    const allow = minuteLimiter(2, () => now);
    expect([allow('ip'), allow('ip'), allow('ip'), allow('other')]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    now = 60_000;
    expect(allow('ip')).toBe(true);
  });
});
