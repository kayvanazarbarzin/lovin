// Drives Keycloak's login pages the way a browser does (cookies, forms, redirects) and exchanges
// the code with PKCE. Test-only: lets the realm tests exercise the real browser flow and OTP.
import { createHash, randomBytes } from 'node:crypto';
import { totp } from './totp.ts';

export interface OidcClient {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface LoginInput {
  username: string;
  password: string;
  /** Answers the OTP page with a code from this secret. */
  totpSecret?: string;
  /** Keycloak refuses a code that was already used, so a second login takes the next window. */
  totpStepOffset?: number;
  /** Completes OTP enrolment when Keycloak demands it; the outcome returns the new secret. */
  enrolTotp?: boolean;
  /** Opts in to OTP, as the account console's "set up authenticator" link does. */
  requestTotpEnrolment?: boolean;
  /** Answers Keycloak's "update password" page (a temporary password) with this one. */
  newPassword?: string;
}

export type LoginOutcome =
  | { kind: 'tokens'; accessToken: string; totpSecret?: string }
  | { kind: 'otp-enrolment-required' }
  | { kind: 'otp-required' }
  | { kind: 'password-update-required' }
  | { kind: 'failed'; html: string };

type Step = { code: string; callback: string } | { html: string };
type Reply = { formId: string; action: string; fields: URLSearchParams } | LoginOutcome;
type CookieJar = Map<string, string>;

export async function browserLogin(client: OidcClient, input: LoginInput): Promise<LoginOutcome> {
  const jar: CookieJar = new Map();
  const verifier = randomBytes(32).toString('base64url');
  const url = authorizeUrl(client, verifier, input.requestTotpEnrolment ?? false);
  let step = await navigate(jar, client.redirectUri, url);
  const answered = new Set<string>();
  let enrolledSecret: string | undefined;
  while ('html' in step) {
    const reply = replyTo(step.html, input);
    if ('kind' in reply) return reply;
    // The same form twice means Keycloak rejected the answer (wrong password, AD down, bad code).
    if (answered.has(reply.formId)) return { kind: 'failed', html: step.html };
    answered.add(reply.formId);
    enrolledSecret ??= reply.fields.get('totpSecret') ?? undefined;
    step = await navigate(jar, client.redirectUri, reply.action, reply.fields);
  }
  const accessToken = await exchangeCode(client, step.code, verifier);
  return enrolledSecret
    ? { kind: 'tokens', accessToken, totpSecret: enrolledSecret }
    : { kind: 'tokens', accessToken };
}

/** Drives Keycloak from an authorization URL the caller built; returns the full callback URL. */
export async function followLogin(
  authorizationUrl: string,
  redirectUri: string,
  input: LoginInput,
): Promise<string> {
  const jar: CookieJar = new Map();
  let step = await navigate(jar, redirectUri, authorizationUrl);
  const answered = new Set<string>();
  while ('html' in step) {
    const reply = replyTo(step.html, input);
    if ('kind' in reply || answered.has(reply.formId))
      throw new Error('Keycloak login did not finish');
    answered.add(reply.formId);
    step = await navigate(jar, redirectUri, reply.action, reply.fields);
  }
  return step.callback;
}

export async function openLoginPage(client: OidcClient): Promise<string> {
  const step = await navigate(
    new Map(),
    client.redirectUri,
    authorizeUrl(client, 'x'.repeat(43), false),
  );
  if (!('html' in step)) throw new Error('expected the login page');
  return step.html;
}

export function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function authorizeUrl(client: OidcClient, verifier: string, enrolTotp: boolean): string {
  const query = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: 'openid',
    state: randomBytes(8).toString('hex'),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  if (enrolTotp) query.set('kc_action', 'CONFIGURE_TOTP');
  return `${client.issuer}/protocol/openid-connect/auth?${query}`;
}

function replyTo(html: string, input: LoginInput): Reply {
  const login = formAction(html, 'kc-form-login');
  if (login) {
    const fields = new URLSearchParams({ username: input.username, password: input.password });
    return { formId: 'kc-form-login', action: login, fields };
  }
  const enrol = formAction(html, 'kc-totp-settings-form');
  const secret = html.match(/name="totpSecret" value="([^"]+)"/)?.[1];
  if (enrol && secret) {
    if (!input.enrolTotp) return { kind: 'otp-enrolment-required' };
    const fields = new URLSearchParams({
      totp: totp(secret),
      totpSecret: secret,
      userLabel: 'test',
    });
    return { formId: 'kc-totp-settings-form', action: enrol, fields };
  }
  const update = formAction(html, 'kc-passwd-update-form');
  if (update) {
    if (!input.newPassword) return { kind: 'password-update-required' };
    const fields = new URLSearchParams({
      'password-new': input.newPassword,
      'password-confirm': input.newPassword,
    });
    return { formId: 'kc-passwd-update-form', action: update, fields };
  }
  const otp = formAction(html, 'kc-otp-login-form');
  if (otp) {
    if (!input.totpSecret) return { kind: 'otp-required' };
    const code = totp(input.totpSecret, Date.now(), input.totpStepOffset ?? 0);
    return { formId: 'kc-otp-login-form', action: otp, fields: new URLSearchParams({ otp: code }) };
  }
  return { kind: 'failed', html };
}

function formAction(html: string, formId: string): string | undefined {
  const tag = html.match(new RegExp(`<form[^>]*id="${formId}"[^>]*>`))?.[0];
  return tag?.match(/action="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
}

/** Follows Keycloak redirects; stops at the client's redirect URI and returns the code. */
async function navigate(
  jar: CookieJar,
  redirectUri: string,
  url: string,
  form?: URLSearchParams,
): Promise<Step> {
  let next = url;
  let init: RequestInit = form ? { method: 'POST', body: form } : {};
  for (let hop = 0; hop < 10; hop += 1) {
    const response = await fetch(next, { ...init, redirect: 'manual', headers: cookies(jar) });
    remember(jar, response);
    const location = response.headers.get('location');
    if (!location) return { html: await response.text() };
    next = new URL(location, next).toString();
    if (next.startsWith(redirectUri)) {
      const code = new URL(next).searchParams.get('code');
      return code ? { code, callback: next } : { html: next };
    }
    init = {};
  }
  throw new Error('too many redirects');
}

function cookies(jar: CookieJar): Record<string, string> {
  return { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') };
}

function remember(jar: CookieJar, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';')[0] ?? '';
    const name = pair.slice(0, pair.indexOf('=')).trim();
    const value = pair.slice(pair.indexOf('=') + 1);
    if (value === '' || /max-age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
}

async function exchangeCode(client: OidcClient, code: string, verifier: string): Promise<string> {
  const response = await fetch(`${client.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: client.redirectUri,
      code_verifier: verifier,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }),
  });
  const body = (await response.json()) as { access_token?: string; error?: string };
  if (!body.access_token)
    throw new Error(`token exchange failed: ${body.error ?? response.status}`);
  return body.access_token;
}
