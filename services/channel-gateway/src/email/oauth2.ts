// OAuth2 login for Exchange Online mailboxes (T-354): the client-credentials grant of a Microsoft
// Entra app gives one access token for SMTP, IMAP and POP3 (XOAUTH2). The token URL is built from a
// fixed authority and the validated tenant, so an account cannot point it elsewhere. Tokens are kept
// in memory until shortly before they expire; the key covers the secret, so a rotated secret gets a
// new token. Errors carry the HTTP status and Entra's error code only, never the secret.
import { createHash } from 'node:crypto';
import type { EmailSettings, MailServer, OAuth2Settings } from './account.ts';
import { EmailAccountError } from './account.ts';

export const MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com';
const SCOPE = 'https://outlook.office365.com/.default';
const TIMEOUT_MS = 10_000;
/** A token is renewed this long before Entra says it expires. */
const MARGIN_MS = 60_000;

export interface TokenOptions {
  /** Token service root; tests point it at a stub. */
  authority?: string;
  now?: () => number;
}

export class OAuth2Error extends Error {}

const cache = new Map<string, { token: string; expiresAt: number }>();

const cacheKey = (auth: OAuth2Settings, authority: string) =>
  createHash('sha256')
    .update([authority, auth.tenant, auth.client_id, auth.client_secret].join('\n'))
    .digest('hex');

interface TokenReply {
  access_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/** `invalid_client AADSTS7000215` from Entra's reply; the description itself can be long. */
function refusal(status: number, reply: TokenReply): string {
  const code = typeof reply.error === 'string' ? ` ${reply.error.slice(0, 60)}` : '';
  const description = typeof reply.error_description === 'string' ? reply.error_description : '';
  const aadsts = /AADSTS\d+/u.exec(description)?.[0];
  return `token endpoint: HTTP ${status}${code}${aadsts ? ` ${aadsts}` : ''}`;
}

async function requestToken(auth: OAuth2Settings, authority: string) {
  const url = `${authority}/${encodeURIComponent(auth.tenant)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: auth.client_id,
    client_secret: auth.client_secret,
    scope: SCOPE,
  });
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new OAuth2Error(`token endpoint unreachable: ${(error as Error).name}`);
  }
  const reply = (await response.json().catch(() => ({}))) as TokenReply;
  if (!response.ok || typeof reply.access_token !== 'string')
    throw new OAuth2Error(refusal(response.status, reply));
  const seconds = typeof reply.expires_in === 'number' ? reply.expires_in : 3600;
  return { token: reply.access_token, seconds };
}

/** A valid access token for the app, from the cache when it has one. */
export async function accessToken(
  auth: OAuth2Settings,
  options: TokenOptions = {},
): Promise<string> {
  const authority = options.authority ?? MICROSOFT_AUTHORITY;
  const now = options.now ?? Date.now;
  const key = cacheKey(auth, authority);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now()) return cached.token;
  const { token, seconds } = await requestToken(auth, authority);
  cache.set(key, { token, expiresAt: now() + seconds * 1000 - MARGIN_MS });
  return token;
}

export type MailLogin = { user: string; password: string } | { user: string; accessToken: string };

/** How to log in to one of the account's servers: its password, or the app's token. */
export async function mailLogin(
  settings: EmailSettings,
  server: MailServer,
  options: TokenOptions = {},
): Promise<MailLogin> {
  if (settings.auth.type === 'oauth2')
    return { user: server.user, accessToken: await accessToken(settings.auth, options) };
  if (!server.password) throw new EmailAccountError('email server password missing');
  return { user: server.user, password: server.password };
}
