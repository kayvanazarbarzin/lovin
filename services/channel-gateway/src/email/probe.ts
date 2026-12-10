// Connection report of an email account (T-354, owner decision 2026-12-10): one check per step of each
// protocol — DNS, connect, TLS, login (`auth`) and, on the inbound server, the mailbox — plus the
// OAuth2 token for Exchange Online. A failed step ends that protocol's report. TLS `none` means the
// server offered no encryption: it is reported, not refused, as before. Details are server replies or
// socket codes, never a password or token.
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import XOAuth2 from 'nodemailer/lib/xoauth2';
import type { EmailSettings, InboundProtocol, MailServer } from './account.ts';
import { inboundOf } from './account.ts';
import { accessToken, mailLogin, type MailLogin, type TokenOptions } from './oauth2.ts';
import { openPop3, type Pop3Error, type TlsMode } from './pop3-client.ts';
import { imapClient } from './receive.ts';

export interface ProbeStep {
  name: string;
  ok: boolean;
  detail?: string;
}
type Protocol = 'smtp' | 'imap' | 'pop3';
const TIMEOUT_MS = 10_000;
const NO_LOGIN = 'no OAuth2 token';
const ignore = () => {};

const step = (scope: Protocol | 'oauth2', name: string, ok: boolean, detail?: string) => ({
  name: `${scope}.${name}`,
  ok,
  ...(detail ? { detail: detail.slice(0, 200) } : {}),
});

function reason(error: unknown): string {
  const { code, message, responseText } = error as Record<string, unknown>;
  return [code, responseText ?? message].filter((part) => typeof part === 'string').join(' ');
}

const TLS_FAILURE = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ALTNAME|certificate/iu;
const isTlsFailure = (error: unknown) => TLS_FAILURE.test(reason(error));

/** The connect step failed, or the TCP connection came up and the TLS handshake failed. */
const connectFailure = (protocol: Protocol, error: unknown) =>
  isTlsFailure(error)
    ? [step(protocol, 'connect', true), step(protocol, 'tls', false, reason(error))]
    : [step(protocol, 'connect', false, reason(error))];

const tlsMode = (secured: boolean, server: MailServer): TlsMode =>
  secured ? (server.secure ? 'implicit' : 'starttls') : 'none';

async function dnsStep(protocol: Protocol, host: string) {
  if (net.isIP(host)) return step(protocol, 'dns', true, host);
  try {
    return step(protocol, 'dns', true, (await lookup(host)).address);
  } catch (error) {
    return step(protocol, 'dns', false, reason(error));
  }
}

/** Runs one step; a string result becomes its detail. */
async function attempt(protocol: Protocol, name: string, run: () => Promise<unknown>) {
  try {
    const detail = await run();
    return step(protocol, name, true, typeof detail === 'string' ? detail : undefined);
  } catch (error) {
    return step(protocol, name, false, reason(error));
  }
}

function smtpConnect(server: MailServer): Promise<SMTPConnection> {
  const connection = new SMTPConnection({
    host: server.host,
    port: server.port,
    secure: server.secure,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });
  // The listener stays: a later error rejects a settled promise (no-op) instead of crashing.
  return new Promise((resolve, reject) => {
    connection.on('error', reject);
    connection.connect(() => resolve(connection));
  });
}

function smtpLogin(connection: SMTPConnection, login: MailLogin): Promise<void> {
  const auth =
    'password' in login
      ? { user: login.user, pass: login.password }
      : {
          user: login.user,
          oauth2: new XOAuth2({ user: login.user, accessToken: login.accessToken }),
        };
  return new Promise((resolve, reject) =>
    connection.login(auth, (error) => (error ? reject(error) : resolve())),
  );
}

async function smtpSteps(server: MailServer, login: MailLogin | null) {
  const steps = [await dnsStep('smtp', server.host)];
  if (!steps[0]?.ok) return steps;
  let connection: SMTPConnection;
  try {
    connection = await smtpConnect(server);
  } catch (error) {
    return [...steps, ...connectFailure('smtp', error)];
  }
  try {
    steps.push(step('smtp', 'connect', true));
    steps.push(step('smtp', 'tls', true, tlsMode(connection.secure, server)));
    if (!login) return [...steps, step('smtp', 'auth', false, NO_LOGIN)];
    return [...steps, await attempt('smtp', 'auth', () => smtpLogin(connection, login))];
  } finally {
    connection.close();
  }
}

async function imapSteps(server: MailServer, login: MailLogin | null) {
  const steps = [await dnsStep('imap', server.host)];
  if (!steps[0]?.ok) return steps;
  if (!login) return [...steps, step('imap', 'auth', false, NO_LOGIN)];
  const client = imapClient(server, login);
  client.on('error', ignore);
  const reached = () => [
    step('imap', 'connect', true),
    step('imap', 'tls', true, tlsMode(client.secureConnection, server)),
  ];
  try {
    await client.connect();
  } catch (error) {
    if (!(error as { authenticationFailed?: boolean }).authenticationFailed)
      return [...steps, ...connectFailure('imap', error)];
    return [...steps, ...reached(), step('imap', 'auth', false, reason(error))];
  }
  try {
    const mailbox = await attempt('imap', 'mailbox', async () => {
      const status = await client.status('INBOX', { messages: true });
      return `INBOX ${status ? (status.messages ?? 0) : '?'}`;
    });
    return [...steps, ...reached(), step('imap', 'auth', true), mailbox];
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function pop3Steps(server: MailServer, login: MailLogin | null) {
  const steps = [await dnsStep('pop3', server.host)];
  if (!steps[0]?.ok) return steps;
  let session;
  try {
    session = await openPop3(server);
  } catch (error) {
    if ((error as Pop3Error).step !== 'tls')
      return [...steps, step('pop3', 'connect', false, reason(error))];
    return [...steps, step('pop3', 'connect', true), step('pop3', 'tls', false, reason(error))];
  }
  const opened = session;
  try {
    steps.push(step('pop3', 'connect', true), step('pop3', 'tls', true, opened.tls));
    if (!login) return [...steps, step('pop3', 'auth', false, NO_LOGIN)];
    const auth = await attempt('pop3', 'auth', () => opened.login(login));
    if (!auth.ok) return [...steps, auth];
    const mailbox = await attempt(
      'pop3',
      'mailbox',
      async () => `INBOX ${(await opened.stat()).count}`,
    );
    await opened.quit().catch(ignore);
    return [...steps, auth, mailbox];
  } finally {
    opened.close();
  }
}

/** Every step of the account's SMTP and inbound servers; `inbound` names the polled protocol. */
export async function probeEmail(
  settings: EmailSettings,
  options: TokenOptions = {},
): Promise<{ steps: ProbeStep[]; inbound: InboundProtocol }> {
  const steps: ProbeStep[] = [];
  if (settings.auth.type === 'oauth2') {
    const auth = settings.auth;
    try {
      await accessToken(auth, options);
      steps.push(step('oauth2', 'token', true));
    } catch (error) {
      steps.push(step('oauth2', 'token', false, (error as Error).message));
    }
  }
  const login = (server: MailServer) => mailLogin(settings, server, options).catch(() => null);
  steps.push(...(await smtpSteps(settings.smtp, await login(settings.smtp))));
  const inbound = inboundOf(settings);
  const probe = inbound.protocol === 'pop3' ? pop3Steps : imapSteps;
  steps.push(...(await probe(inbound.server, await login(inbound.server))));
  return { steps, inbound: inbound.protocol };
}
