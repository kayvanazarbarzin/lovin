// @integration — BFF session against the production realm (Keycloak + Samba AD in Testcontainers),
// a real Valkey, and Keycloak's back-channel logout calling this process via host.docker.internal.
// Browser-side checks (document.cookie/storage) need Playwright, not approved yet.
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { disableRyukOnWindows, freePort, startOnFreePorts } from '@lavin/test-kit';
import { Redis } from 'ioredis';
import { createRemoteJWKSet } from 'jose';
import * as oidc from 'openid-client';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeJwt, followLogin } from '../../../tools/keycloak-realm/src/browser-login.ts';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import {
  backchannelLogout,
  completeLogin,
  csrfValid,
  freshSession,
  LOGIN_COOKIE,
  logout,
  safeReturnTo,
  SESSION_COOKIE,
  startLogin,
  type AuthDeps,
} from './lib/auth/flow.ts';
import { loginStore, sessionStore } from './lib/auth/store.ts';

disableRyukOnWindows();
const VALKEY =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';
const WEB = new URL('http://localhost:3000');
let stack: RealmStack;
let valkey: StartedTestContainer;
let redis: Redis;
let hook: Server;
let deps: AuthDeps;
const received: number[] = [];

async function startBackchannelEndpoint(): Promise<number> {
  const port = await freePort();
  hook = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const token = new URLSearchParams(body).get('logout_token') ?? '';
      backchannelLogout(deps, token)
        .then((removed) => {
          received.push(removed);
          response.writeHead(200).end();
        })
        .catch(() => response.writeHead(400).end());
    });
  });
  await new Promise<void>((resolve) => hook.listen(port, resolve));
  return port;
}

async function startValkey() {
  const password = randomBytes(24).toString('hex');
  valkey = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY)
      .withCommand(['valkey-server', '--requirepass', password])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  redis = new Redis({ host: valkey.getHost(), port: valkey.getMappedPort(6379), password });
}

beforeAll(async () => {
  const port = await startBackchannelEndpoint();
  const backchannel = `http://host.docker.internal:${port}/auth/backchannel-logout`;
  await Promise.all([
    startRealmStack({ KEYCLOAK_WEB_BACKCHANNEL_URL: backchannel }).then((value) => {
      stack = value;
    }),
    startValkey(),
  ]);
  const issuer = new URL(stack.keycloakUrl + '/realms/lavin');
  const configuration = await oidc.discovery(
    issuer,
    'lavin-web',
    stack.secrets.webClientSecret,
    undefined,
    {
      execute: [oidc.allowInsecureRequests],
    },
  );
  deps = {
    oidc: configuration,
    logins: loginStore(redis),
    sessions: sessionStore(redis),
    webUrl: WEB,
    clientId: 'lavin-web',
    jwks: createRemoteJWKSet(new URL(configuration.serverMetadata().jwks_uri ?? '')),
  };
}, 900_000);

afterAll(async () => {
  redis?.disconnect();
  hook?.close();
  await Promise.all([stack?.stop(), valkey?.stop()]);
}, 120_000);

async function signIn(returnTo: string | null = '/') {
  const login = await startLogin(deps, returnTo);
  const callback = await followLogin(login.location, new URL('/auth/callback', WEB).href, {
    username: 'breakglass',
    password: stack.secrets.breakGlassPassword,
  });
  return {
    login,
    callback: new URL(callback),
    done: await completeLogin(deps, new URL(callback).search, login.cookie.value),
  };
}

async function adminLogout(userId: string) {
  const tokenResponse = await fetch(
    stack.keycloakUrl + '/realms/master/protocol/openid-connect/token',
    {
      method: 'POST',
      body: new URLSearchParams({
        client_id: 'admin-cli',
        grant_type: 'password',
        username: 'admin',
        password: stack.secrets.adminPassword,
      }),
    },
  );
  const { access_token } = (await tokenResponse.json()) as { access_token: string };
  const response = await fetch(`${stack.keycloakUrl}/admin/realms/lavin/users/${userId}/logout`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + access_token },
  });
  expect(response.status).toBe(204);
}

describe('BFF session', () => {
  it('login keeps tokens on the server: the browser gets one opaque __Host- cookie', async () => {
    const { login, done } = await signIn('/admin/settings?tab=org');
    expect(login.cookie.name).toBe(LOGIN_COOKIE);
    expect(done.cookie.name).toBe(SESSION_COOKIE);
    expect(done.cookie.value).toMatch(/^[\w-]{43}$/);
    expect(done.location).toBe('http://localhost:3000/admin/settings?tab=org');
    const session = await freshSession(deps, done.cookie.value);
    if (!session) throw new Error('session missing');
    expect(decodeJwt(session.accessToken)).toMatchObject({
      aud: expect.arrayContaining(['lavin-api']),
    });
    expect(done.cookie.value).not.toContain(session.accessToken.slice(0, 20));
    await expect(completeLogin(deps, '?code=x&state=y', login.cookie.value)).rejects.toThrow(
      /expired/,
    );
    expect([
      safeReturnTo('//evil.example'),
      safeReturnTo('https://evil.example'),
      safeReturnTo('/\\evil'),
    ]).toEqual(['/', '/', '/']);
  });

  it('refresh rotation: an expiring token is refreshed once, the old refresh token is dead', async () => {
    const { done } = await signIn();
    const before = await deps.sessions.read(done.cookie.value);
    if (!before) throw new Error('session missing');
    await deps.sessions.save(done.cookie.value, { ...before, accessExpiresAt: Date.now() }, 600);
    const [first, second] = await Promise.all([
      freshSession(deps, done.cookie.value),
      freshSession(deps, done.cookie.value),
    ]);
    expect(first?.refreshToken).not.toBe(before.refreshToken);
    expect(second?.accessToken).toBe(first?.accessToken);
    await expect(oidc.refreshTokenGrant(deps.oidc, before.refreshToken)).rejects.toThrow();
  });

  it('mutations need the page origin and the session CSRF token', async () => {
    const { done } = await signIn();
    const session = await deps.sessions.read(done.cookie.value);
    const base = { session, webUrl: WEB };
    expect(csrfValid({ ...base, origin: WEB.origin, token: session?.csrf ?? null })).toBe(true);
    expect(
      csrfValid({ ...base, origin: 'https://evil.example', token: session?.csrf ?? null }),
    ).toBe(false);
    expect(csrfValid({ ...base, origin: WEB.origin, token: 'guess' })).toBe(false);
    expect(csrfValid({ ...base, origin: WEB.origin, token: null })).toBe(false);
  });

  it('back-channel logout from Keycloak ends the web session within 60 s; forged tokens are refused', async () => {
    const { done } = await signIn();
    const session = await freshSession(deps, done.cookie.value);
    if (!session) throw new Error('session missing');
    await expect(backchannelLogout(deps, 'forged.token.value')).rejects.toThrow();
    const started = Date.now();
    await adminLogout(session.subject);
    await vi.waitFor(async () => expect(await deps.sessions.read(done.cookie.value)).toBeNull(), {
      timeout: 58_000,
      interval: 250,
    });
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(received.some((count) => count >= 1)).toBe(true);
    expect(await freshSession(deps, done.cookie.value)).toBeNull();
  });

  it('logout removes the session and sends the browser to Keycloak end-session', async () => {
    const { done } = await signIn();
    const location = new URL(await logout(deps, done.cookie.value));
    expect(location.pathname).toMatch(/\/protocol\/openid-connect\/logout$/);
    expect(location.searchParams.get('post_logout_redirect_uri')).toBe('http://localhost:3000/');
    expect(location.searchParams.get('id_token_hint')).toBeTruthy();
    expect(await deps.sessions.read(done.cookie.value)).toBeNull();
  });
});
