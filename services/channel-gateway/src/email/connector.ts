// Email behind the ChannelConnector contract (ADR-005 §Channel 1–2): text out over SMTP, inbound by
// IMAP or POP3 polling (`pollMailbox`). Email has no push webhook, and attachments out are not built
// yet, so those answer UNSUPPORTED_CAPABILITY. SMTP logs in with the password or, for Exchange
// Online, with the app's OAuth2 token (XOAUTH2, T-354).
import nodemailer from 'nodemailer';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from '../connector.ts';
import type { EmailAccount, MailServer } from './account.ts';
import { mailLogin, type MailLogin } from './oauth2.ts';

const EMAIL_CAPABILITIES: readonly Capability[] = ['text', 'polling'];
const VERIFY_TIMEOUT_MS = 10_000;

export interface EmailMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
  /** Only the URL: a comment in List-Unsubscribe trips up some parsers. */
  list?: { unsubscribe: string };
}
/** Sends one mail; returns the provider message id. Replaceable so tests can count SMTP calls. */
export type MailSender = (account: EmailAccount, mail: EmailMail) => Promise<string>;

/** nodemailer's auth object for a password or an OAuth2 access token. */
export const smtpAuth = (login: MailLogin) =>
  'password' in login
    ? { user: login.user, pass: login.password }
    : { type: 'OAuth2' as const, user: login.user, accessToken: login.accessToken };

function smtpTransport(smtp: MailServer, login: MailLogin) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: smtpAuth(login),
    connectionTimeout: VERIFY_TIMEOUT_MS,
    greetingTimeout: VERIFY_TIMEOUT_MS,
  });
}

async function transport(account: EmailAccount) {
  const { smtp } = account.settings;
  return smtpTransport(smtp, await mailLogin(account.settings, smtp));
}

export const smtpSender: MailSender = async (account, mail) => {
  const smtp = await transport(account);
  try {
    return (await smtp.sendMail(mail)).messageId;
  } finally {
    smtp.close();
  }
};

/** SMTP login check. The error text is the server's reply or a socket code, never our password. */
async function smtpHealth(account: EmailAccount): Promise<Health> {
  let smtp;
  try {
    smtp = await transport(account);
  } catch (error) {
    return { up: false, detail: (error as Error).message.slice(0, 200) };
  }
  try {
    await smtp.verify();
    return { up: true };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { up: false, detail: `SMTP ${typeof code === 'string' ? code : 'error'}` };
  } finally {
    smtp.close();
  }
}

export function emailConnector(
  account: EmailAccount,
  sender: MailSender = smtpSender,
): ChannelConnector {
  return {
    provider: 'email',
    connect: async () => {
      const health = await smtpHealth(account);
      if (!health.up) throw new Error(health.detail);
    },
    health: () => smtpHealth(account),
    verifyInbound: () => unsupported('webhook'),
    receive: () => unsupported('webhook'),
    sendText: async (message) => {
      const mail: EmailMail = {
        from: account.settings.from,
        to: message.to,
        subject: message.subject ?? '',
        text: message.text,
        headers: message.headers ?? {},
        ...(message.unsubscribeUrl ? { list: { unsubscribe: message.unsubscribeUrl } } : {}),
      };
      return { providerRef: await sender(account, mail) };
    },
    sendMedia: () => unsupported('media'),
    listCapabilities: () => EMAIL_CAPABILITIES,
    // Credentials are re-read from the secret store for every account load.
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    // Every send and check opens and closes its own SMTP connection.
    disconnect: async () => {},
  };
}
