import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  checkDetail,
  checkLabel,
  createBody,
  testBody,
  updateBody,
  verifiedCapabilities,
  type ChannelAccount,
} from './account-model.ts';

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.set(name, value);
  return data;
};

const MAIL = {
  provider: 'email',
  display_name: 'پشتیبانی',
  from: 'support@example.com',
  smtp_host: 'smtp.example.com',
  smtp_port: '465',
  smtp_secure: 'on',
  smtp_user: 'support',
  smtp_password: 's1',
  imap_host: 'imap.example.com',
  imap_port: '993',
  imap_secure: 'on',
  imap_user: 'support',
  imap_password: 's2',
};

describe('channel account model', () => {
  it('builds a bot account body with the token and mode', () => {
    const body = createBody(
      form({ provider: 'bale', display_name: ' بات ', mode: 'polling', token: ' 1:abc ' }),
    );
    expect(body).toEqual({
      provider: 'bale',
      display_name: 'بات',
      mode: 'polling',
      credentials: { token: '1:abc' },
    });
  });

  it('builds an email body with SMTP and IMAP servers, always polling', () => {
    expect(createBody(form(MAIL))).toEqual({
      provider: 'email',
      display_name: 'پشتیبانی',
      mode: 'polling',
      credentials: {
        from: 'support@example.com',
        auth: { type: 'password' },
        smtp: {
          host: 'smtp.example.com',
          port: 465,
          secure: true,
          user: 'support',
          password: 's1',
        },
        imap: {
          host: 'imap.example.com',
          port: 993,
          secure: true,
          user: 'support',
          password: 's2',
        },
      },
    });
  });

  it('builds a POP3 account that logs in to Exchange Online by OAuth2 (T-354)', () => {
    const exchange = {
      provider: 'email',
      display_name: 'Exchange',
      from: 'support@contoso.example',
      auth: 'oauth2',
      oauth_tenant: ' contoso.onmicrosoft.com ',
      oauth_client_id: '11111111-2222-3333-4444-555555555555',
      oauth_client_secret: 'app-secret',
      inbound: 'pop3',
      pop3_leave: 'on',
      smtp_host: 'smtp.office365.com',
      smtp_port: '587',
      smtp_user: 'support@contoso.example',
      smtp_password: 'ignored',
      pop3_host: 'outlook.office365.com',
      pop3_port: '995',
      pop3_secure: 'on',
      pop3_user: 'support@contoso.example',
    };
    expect(createBody(form(exchange))?.credentials).toEqual({
      from: 'support@contoso.example',
      auth: {
        type: 'oauth2',
        tenant: 'contoso.onmicrosoft.com',
        client_id: '11111111-2222-3333-4444-555555555555',
        client_secret: 'app-secret',
      },
      smtp: {
        host: 'smtp.office365.com',
        port: 587,
        secure: false,
        user: 'support@contoso.example',
      },
      pop3: {
        host: 'outlook.office365.com',
        port: 995,
        secure: true,
        user: 'support@contoso.example',
        leave_on_server: true,
      },
    });
    expect(createBody(form({ ...exchange, oauth_client_secret: '' }))).toBeNull();
  });

  it('labels email test steps in the user language', () => {
    const t = translator('en');
    expect(checkLabel({ name: 'pop3.auth', ok: false }, t)).toBe('POP3 · Sign-in');
    expect(checkLabel({ name: 'oauth2.token', ok: true }, t)).toBe('OAuth2 · Access token');
    expect(checkLabel({ name: 'text', ok: true }, t)).toBe('text');
    expect(checkDetail({ name: 'smtp.tls', ok: true, detail: 'none' }, t)).toBe('Not encrypted');
    expect(checkDetail({ name: 'imap.auth', ok: false, detail: 'NO [AUTH]' }, t)).toBe('NO [AUTH]');
  });

  it('refuses a provider the API cannot create or a missing credential', () => {
    expect(createBody(form({ provider: 'rubika', display_name: 'x', token: '1:a' }))).toBeNull();
    expect(createBody(form({ provider: 'bale', display_name: 'x' }))).toBeNull();
  });

  it('keeps the credential on an edit without one', () => {
    expect(updateBody(form({ display_name: 'بات', mode: 'webhook' }), 'telegram')).toEqual({
      display_name: 'بات',
      mode: 'webhook',
    });
    expect(updateBody(form({ display_name: 'ایمیل' }), 'email')).toEqual({
      display_name: 'ایمیل',
    });
  });

  it('sends only the test targets that were typed', () => {
    expect(testBody(form({ test_recipient: ' 42 ', test_channel: '' }))).toEqual({
      test_recipient: '42',
    });
  });

  it('lists the verified capabilities', () => {
    const account = {
      capabilities: {
        text: { supported: true, verified_at: '2026-12-08T10:00:00Z' },
        channel_post: { supported: true, verified_at: null },
        media: { verified_at: '2026-12-08T10:00:00Z' },
      },
    } as unknown as ChannelAccount;
    expect(verifiedCapabilities(account)).toEqual(['media', 'text']);
  });
});
