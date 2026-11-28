// BFF login flow (ADR-003 §5–6): Authorization Code + PKCE with state and nonce, server session,
// refresh rotation behind a per-session lock, RP-initiated and back-channel logout. Framework-free
// so it can be tested against a real Keycloak; Next route handlers only adapt requests.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { jwtVerify, type JWTVerifyGetKey } from 'jose';
import * as oidc from 'openid-client';
import { newId, type LoginStore, type Session, type SessionStore } from './store.ts';

export const SESSION_COOKIE = '__Host-lavin-session';
export const LOGIN_COOKIE = '__Host-lavin-login';
const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const REFRESH_MARGIN_MS = 30_000;

export interface AuthDeps {
  oidc: oidc.Configuration;
  logins: LoginStore;
  sessions: SessionStore;
  webUrl: URL;
  clientId: string;
  jwks: JWTVerifyGetKey;
}

/** httpOnly, Secure, SameSite=Lax, Path=/ (required by the `__Host-` prefix). */
export interface CookieSpec {
  name: string;
  value: string;
  maxAge: number;
}

/** Same-site relative path only; anything else (`//evil`, `https://…`, `/\\x`) becomes `/`. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return '/';
  return value;
}

export async function startLogin(deps: AuthDeps, returnTo: string | null) {
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const loginId = await deps.logins.save({
    verifier,
    state,
    nonce,
    returnTo: safeReturnTo(returnTo),
  });
  const location = oidc.buildAuthorizationUrl(deps.oidc, {
    redirect_uri: new URL('/auth/callback', deps.webUrl).href,
    scope: 'openid',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  return { location: location.href, cookie: { name: LOGIN_COOKIE, value: loginId, maxAge: 600 } };
}

function sessionFrom(
  tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers,
  csrf: string,
): Session {
  const claims = tokens.claims();
  if (!claims || !tokens.refresh_token || !tokens.id_token)
    throw new Error('incomplete token response');
  return {
    subject: claims.sub,
    sid: typeof claims['sid'] === 'string' ? claims['sid'] : null,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    idToken: tokens.id_token,
    accessExpiresAt: Date.now() + (tokens.expiresIn() ?? 60) * 1000,
    csrf,
  };
}

const sessionTtl = (tokens: oidc.TokenEndpointResponse) =>
  Number(tokens['refresh_expires_in'] ?? 1800) || 1800;

/** Exchanges the code; the search string is the callback's query (`?code=…&state=…`). */
export async function completeLogin(deps: AuthDeps, search: string, loginId: string | undefined) {
  const pending = loginId ? await deps.logins.take(loginId) : null;
  if (!pending) throw new Error('login expired or already used');
  const callback = new URL('/auth/callback' + search, deps.webUrl);
  const tokens = await oidc.authorizationCodeGrant(deps.oidc, callback, {
    pkceCodeVerifier: pending.verifier,
    expectedState: pending.state,
    expectedNonce: pending.nonce,
    idTokenExpected: true,
  });
  const sessionId = newId();
  const ttl = sessionTtl(tokens);
  await deps.sessions.save(
    sessionId,
    sessionFrom(tokens, randomBytes(32).toString('base64url')),
    ttl,
  );
  return {
    location: new URL(pending.returnTo, deps.webUrl).href,
    cookie: { name: SESSION_COOKIE, value: sessionId, maxAge: ttl },
  };
}

async function refresh(
  deps: AuthDeps,
  sessionId: string,
  session: Session,
): Promise<Session | null> {
  try {
    const tokens = await oidc.refreshTokenGrant(deps.oidc, session.refreshToken);
    const next = { ...sessionFrom(tokens, session.csrf), sid: session.sid };
    await deps.sessions.save(sessionId, next, sessionTtl(tokens));
    return next;
  } catch {
    // Revoked, expired or reused refresh token: the session is over.
    await deps.sessions.remove(sessionId);
    return null;
  }
}

/** The session with an access token valid for at least 30 s, refreshing (rotation) if needed. */
export async function freshSession(
  deps: AuthDeps,
  sessionId: string | undefined,
): Promise<Session | null> {
  if (!sessionId) return null;
  for (let attempt = 0; attempt < 15; attempt++) {
    const session = await deps.sessions.read(sessionId);
    if (!session || session.accessExpiresAt - Date.now() > REFRESH_MARGIN_MS) return session;
    if (await deps.sessions.lockRefresh(sessionId)) {
      try {
        return await refresh(deps, sessionId, session);
      } finally {
        await deps.sessions.unlockRefresh(sessionId);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}

/** Ends the web session and returns Keycloak's end-session URL (RP-initiated logout). */
export async function logout(deps: AuthDeps, sessionId: string | undefined): Promise<string> {
  const session = sessionId ? await deps.sessions.read(sessionId) : null;
  if (sessionId) await deps.sessions.remove(sessionId);
  const home = new URL('/', deps.webUrl).href;
  if (!session) return home;
  return oidc.buildEndSessionUrl(deps.oidc, {
    id_token_hint: session.idToken,
    post_logout_redirect_uri: home,
  }).href;
}

/** Verifies a Keycloak logout token (OIDC Back-Channel Logout 1.0 §2.6) and drops its sessions. */
export async function backchannelLogout(deps: AuthDeps, logoutToken: string): Promise<number> {
  const { payload } = await jwtVerify(logoutToken, deps.jwks, {
    issuer: deps.oidc.serverMetadata().issuer,
    audience: deps.clientId,
    maxTokenAge: '2 minutes',
    // Keycloak's clock may run a little ahead (iat "in the future"); seen ~1 s with Docker.
    clockTolerance: '30 seconds',
  });
  const events = payload['events'] as Record<string, unknown> | undefined;
  if (!events?.[BACKCHANNEL_EVENT] || 'nonce' in payload || typeof payload['sid'] !== 'string')
    throw new Error('not a back-channel logout token');
  return deps.sessions.removeBySid(payload['sid']);
}

/** Mutations need the page's own origin and the session's CSRF token (header or form field). */
export function csrfValid(input: {
  origin: string | null;
  token: string | null;
  session: Session | null;
  webUrl: URL;
}) {
  if (!input.session || !input.token || input.origin !== input.webUrl.origin) return false;
  const expected = Buffer.from(input.session.csrf);
  const given = Buffer.from(input.token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
