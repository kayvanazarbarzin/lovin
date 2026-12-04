// Email behind the ChannelConnector contract (ADR-005 §Channel 1–2): text out over SMTP, inbound by
// IMAP polling (`pollMailbox`). Email has no push webhook, and attachments out are not built yet,
// so those answer UNSUPPORTED_CAPABILITY.
import nodemailer from 'nodemailer';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from '../connector.ts';
import type { EmailAccount } from './account.ts';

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

function transport(account: EmailAccount) {
  const { smtp } = account.settings;
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: VERIFY_TIMEOUT_MS,
    greetingTimeout: VERIFY_TIMEOUT_MS,
  });
}

export const smtpSender: MailSender = async (account, mail) => {
  const smtp = transport(account);
  try {
    return (await smtp.sendMail(mail)).messageId;
  } finally {
    smtp.close();
  }
};

/** SMTP login check. The error text is the server's reply or a socket code, never our password. */
async function smtpHealth(account: EmailAccount): Promise<Health> {
  const smtp = transport(account);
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
