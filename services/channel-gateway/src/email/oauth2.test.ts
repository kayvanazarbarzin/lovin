// T-354: the OAuth2 client-credentials flow against a stub token endpoint — form body and URL, the
// in-memory cache and its renewal, Entra refusals without the secret — and the email connection report
// of an OAuth2 account (token step first; refused ports end each protocol at `connect`).
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailSettingsSchema } from './account.ts';
import { accessToken, mailLogin, OAuth2Error } from './oauth2.ts';
import { probeEmail } from './probe.ts';

const SECRET = 'app-secret-value-1';
const requests: { url: string; body: URLSearchParams }[] = [];
let issued = 0;
let server: Server;
let authority: string;

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void readBody(request).then((body) => {
      requests.push({ url: request.url ?? '', body });
      response.setHeader('content-type', 'application/json');
      if (body.get('client_secret') !== SECRET) {
        response.statusCode = 401;
        const description = `AADSTS7000215: Invalid client secret provided. Trace ${SECRET}`;
        response.end(JSON.stringify({ error: 'invalid_client', error_description: description }));
        return;
      }
      issued += 1;
      response.end(JSON.stringify({ access_token: `token-${issued}`, expires_in: 3600 }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  authority = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

const app = (tenant: string, secret = SECRET) => ({
  type: 'oauth2' as const,
  tenant,
  client_id: '11111111-2222-3333-4444-555555555555',
  client_secret: secret,
});

/** A local port nothing listens on: connections are refused at once. */
async function closedPort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

describe('OAuth2 client credentials (T-354)', () => {
  it('asks the tenant token URL with the client-credentials form, then serves the cache', async () => {
    let now = 1_000_000;
    const options = { authority, now: () => now };
    expect(await accessToken(app('contoso.onmicrosoft.com'), options)).toBe('token-1');
    expect(await accessToken(app('contoso.onmicrosoft.com'), options)).toBe('token-1');
    expect(requests).toHaveLength(1);
    const [first] = requests;
    expect(first?.url).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/token');
    expect(Object.fromEntries(first?.body ?? [])).toEqual({
      grant_type: 'client_credentials',
      client_id: '11111111-2222-3333-4444-555555555555',
      client_secret: SECRET,
      scope: 'https://outlook.office365.com/.default',
    });
    now += 3600 * 1000; // past expiry minus the renewal margin
    expect(await accessToken(app('contoso.onmicrosoft.com'), options)).toBe('token-2');
  });

  it('a refused secret names the Entra code, never the secret', async () => {
    const refused = accessToken(app('fabrikam.example', 'wrong-secret-xyz'), { authority });
    await expect(refused).rejects.toBeInstanceOf(OAuth2Error);
    const message = await refused.catch((error: Error) => error.message);
    expect(message).toBe('token endpoint: HTTP 401 invalid_client AADSTS7000215');
    expect(message).not.toContain('wrong-secret-xyz');
    expect(message).not.toContain(SECRET);
  });

  it('a tenant that could change the URL path is refused by the settings schema', () => {
    const settings = (tenant: string) =>
      emailSettingsSchema.safeParse({
        from: 'support@contoso.example',
        auth: app(tenant),
        smtp: {
          host: 'smtp.office365.com',
          port: 587,
          secure: false,
          user: 'support@contoso.example',
        },
        imap: {
          host: 'outlook.office365.com',
          port: 993,
          secure: true,
          user: 'support@contoso.example',
        },
      }).success;
    expect(settings('contoso.onmicrosoft.com')).toBe(true);
    expect(settings('../common')).toBe(false);
    expect(settings('contoso/oauth2')).toBe(false);
  });

  it('password accounts log in with the password; OAuth2 accounts with the token', async () => {
    const mailbox = { host: 'mail', port: 993, secure: true, user: 'support@contoso.example' };
    const parsed = emailSettingsSchema.parse({
      from: 'support@contoso.example',
      auth: app('login.example'),
      smtp: mailbox,
      pop3: mailbox,
    });
    expect(await mailLogin(parsed, mailbox, { authority })).toEqual({
      user: 'support@contoso.example',
      accessToken: expect.stringMatching(/^token-\d+$/u),
    });
    const withPassword = { ...mailbox, password: 'p' };
    const plain = emailSettingsSchema.parse({
      from: 'support@contoso.example',
      smtp: withPassword,
      imap: withPassword,
    });
    expect(plain.auth).toEqual({ type: 'password' });
    expect(await mailLogin(plain, withPassword)).toEqual({
      user: 'support@contoso.example',
      password: 'p',
    });
  });

  it('the report starts with the token step and ends each protocol at a refused connect', async () => {
    const port = await closedPort();
    const local = { host: '127.0.0.1', port, secure: false, user: 'support@contoso.example' };
    const settings = emailSettingsSchema.parse({
      from: 'support@contoso.example',
      auth: app('report.example'),
      smtp: local,
      pop3: local,
    });
    const { steps, inbound } = await probeEmail(settings, { authority });
    expect(inbound).toBe('pop3');
    expect(steps.map((step) => [step.name, step.ok])).toEqual([
      ['oauth2.token', true],
      ['smtp.dns', true],
      ['smtp.connect', false],
      ['pop3.dns', true],
      ['pop3.connect', false],
    ]);
    const refused = emailSettingsSchema.parse({ ...settings, auth: app('report.example', 'bad') });
    const report = await probeEmail(refused, { authority });
    expect(report.steps[0]).toEqual({
      name: 'oauth2.token',
      ok: false,
      detail: 'token endpoint: HTTP 401 invalid_client AADSTS7000215',
    });
  });

  it('a password account without a password is refused by the schema', () => {
    const mailbox = { host: 'mail', port: 993, secure: true, user: 'u' };
    const result = emailSettingsSchema.safeParse({
      from: 'a@b.test',
      smtp: mailbox,
      imap: mailbox,
    });
    expect(result.success).toBe(false);
    const both = emailSettingsSchema.safeParse({
      from: 'a@b.test',
      smtp: { ...mailbox, password: 'p' },
      imap: { ...mailbox, password: 'p' },
      pop3: { ...mailbox, password: 'p' },
    });
    expect(both.success).toBe(false);
  });
});
