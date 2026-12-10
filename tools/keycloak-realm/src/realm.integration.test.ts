// @integration — needs Docker. Samba AD + Keycloak, realm applied from infra/keycloak/realm by
// keycloak-config-cli; logins go through the real browser flow. T-008, AT-02.
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminApi, createLocalUser, userId, type AdminApi } from './admin-api.ts';
import {
  browserLogin,
  decodeJwt,
  openLoginPage,
  type LoginInput,
  type LoginOutcome,
  type OidcClient,
} from './browser-login.ts';
import { secret, startRealmStack, type RealmStack } from './stack.ts';

disableRyukOnWindows();

let stack: RealmStack;
let admin: AdminApi;
let web: OidcClient;
const agent = { username: 'local.agent', password: secret() };
const sysadmin = { username: 'local.sysadmin', password: secret() };

beforeAll(async () => {
  stack = await startRealmStack();
  admin = adminApi(stack.keycloakUrl, stack.secrets.adminPassword);
  web = {
    issuer: `${stack.keycloakUrl}/realms/lavin`,
    clientId: 'lavin-web',
    clientSecret: stack.secrets.webClientSecret,
    redirectUri: 'http://localhost:3000/auth/callback',
  };
}, 900_000);

afterAll(async () => {
  await stack?.stop();
});

function claims(outcome: LoginOutcome): Record<string, unknown> {
  if (outcome.kind !== 'tokens') throw new Error(`expected tokens, got ${outcome.kind}`);
  return decodeJwt(outcome.accessToken);
}

function realmRoles(tokenClaims: Record<string, unknown>): string[] {
  return (tokenClaims['realm_access'] as { roles: string[] } | undefined)?.roles ?? [];
}

async function tokenRequest(fields: Record<string, string>): Promise<Record<string, string>> {
  const response = await fetch(`${web.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams(fields),
  });
  return (await response.json()) as Record<string, string>;
}

/** Enrols OTP, then checks the password alone is refused and password + TOTP works. */
async function expectOtpEnforced(user: LoginInput, enrolment: LoginOutcome): Promise<void> {
  const totpSecret = enrolment.kind === 'tokens' ? enrolment.totpSecret : undefined;
  expect(totpSecret).toBeTruthy();
  expect(await browserLogin(web, user)).toEqual({ kind: 'otp-required' });
  // A second OTP challenge in the same login would come back as `failed`.
  const withOtp = await browserLogin(web, {
    ...user,
    totpSecret: totpSecret ?? '',
    totpStepOffset: 1,
  });
  expect(withOtp.kind).toBe('tokens');
}

describe('realm lavin', () => {
  it('serves a Persian right-to-left login page with the lavin theme', async () => {
    const html = await openLoginPage(web);
    expect(html).toMatch(/<html[^>]*lang="fa"[^>]*dir="rtl"/);
    expect(html).toMatch(/login\/lavin\/css\/lavin\.css/);
  });

  it('AD user login issues a token with tenant_id, AD groups and audience lavin-api', async () => {
    const outcome = await browserLogin(web, {
      username: 'ad.sales1',
      password: stack.secrets.adUserPassword,
    });
    const token = claims(outcome);
    expect(token['tenant_id']).toBe(stack.secrets.tenantId);
    expect(token['groups']).toEqual(['lavin-sales']);
    expect([token['aud']].flat()).toContain('lavin-api');
  });

  it('local user login issues a token with tenant_id', async () => {
    const tenantId = stack.secrets.tenantId;
    await createLocalUser(admin, { ...agent, tenantId });
    const token = claims(await browserLogin(web, agent));
    expect(token['tenant_id']).toBe(tenantId);
    expect(token['preferred_username']).toBe('local.agent');
    expect(token['principal_type']).toBeUndefined();
  });

  it('OTP is voluntary by default: an admin without OTP logs in; password grant stays refused', async () => {
    await createLocalUser(admin, {
      ...sysadmin,
      tenantId: stack.secrets.tenantId,
      realmRoles: ['system_admin'],
    });
    expect(realmRoles(claims(await browserLogin(web, sysadmin)))).toContain('system_admin');
    const user = { ...sysadmin, grant_type: 'password' };
    const viaWeb = await tokenRequest({
      ...user,
      client_id: 'lavin-web',
      client_secret: stack.secrets.webClientSecret,
    });
    const viaAdminCli = await tokenRequest({ ...user, client_id: 'admin-cli' });
    expect([viaWeb['error'], viaAdminCli['error']]).toEqual([
      'unauthorized_client',
      'unauthorized_client',
    ]);
  });

  it('any user can opt in to OTP and is then asked for it at every login', async () => {
    const enrolment = await browserLogin(web, {
      ...agent,
      requestTotpEnrolment: true,
      enrolTotp: true,
    });
    expect(enrolment.kind).toBe('tokens');
    await expectOtpEnforced(agent, enrolment);
  });

  it('service account token carries tenant_id, principal_type and audience lavin-api', async () => {
    const response = await tokenRequest({
      grant_type: 'client_credentials',
      client_id: 'lavin-worker',
      client_secret: stack.secrets.workerClientSecret,
    });
    const token = decodeJwt(response['access_token'] ?? '');
    expect(token['tenant_id']).toBe(stack.secrets.tenantId);
    expect(token['principal_type']).toBe('service');
    expect(token['azp']).toBe('lavin-worker');
    expect([token['aud']].flat()).toContain('lavin-api');
  });

  it('client secret rotation (T-417 drill): after the realm is re-applied only the new secret works', async () => {
    const grant = (clientSecret: string) =>
      tokenRequest({
        grant_type: 'client_credentials',
        client_id: 'lavin-worker',
        client_secret: clientSecret,
      });
    const rotated = secret();
    await stack.applyRealm({ KEYCLOAK_WORKER_CLIENT_SECRET: rotated });
    const old = await grant(stack.secrets.workerClientSecret);
    expect(old['access_token']).toBeUndefined();
    expect(old['error']).toBe('unauthorized_client');
    expect((await grant(rotated))['access_token']).toBeTruthy();
    await stack.applyRealm(); // back to the stack's secret for the tests after this one
    expect((await grant(stack.secrets.workerClientSecret))['access_token']).toBeTruthy();
  });

  it('admin OTP switch on: an admin without OTP must enrol, then is asked once per login', async () => {
    // The admin OTP setting (T-345) binds the browser flow through the Admin API.
    await stack.directory.bindBrowserFlow(true);
    expect(await browserLogin(web, sysadmin)).toEqual({ kind: 'otp-enrolment-required' });
    const enrolment = await browserLogin(web, { ...sysadmin, enrolTotp: true });
    expect(realmRoles(claims(enrolment))).toContain('system_admin');
    await expectOtpEnforced(sysadmin, enrolment);
  });

  it('AT-02 AD down: break-glass logs in with OTP and the login event is recorded', async () => {
    const breakGlass = { username: 'breakglass', password: stack.secrets.breakGlassPassword };
    const breakGlassId = await userId(admin, breakGlass.username);
    await stack.samba.stop();

    const adUser = await browserLogin(web, {
      username: 'ad.sales1',
      password: stack.secrets.adUserPassword,
    });
    expect(adUser.kind).toBe('failed');

    // The admin switch is still on: the first login enrols OTP, later logins must present it.
    const enrolment = await browserLogin(web, { ...breakGlass, enrolTotp: true });
    expect(realmRoles(claims(enrolment))).toContain('super_admin');
    expect(claims(enrolment)['tenant_id']).toBe(stack.secrets.tenantId);
    await expectOtpEnforced(breakGlass, enrolment);

    const events = await admin.get<{ type: string; userId: string }[]>(
      `/events?type=LOGIN&user=${breakGlassId}`,
    );
    expect(events.length).toBe(2);

    // Re-applying the realm (every `stack:up`) keeps the password, the enrolled OTP and the
    // admin OTP flow the setting bound.
    await stack.applyRealm();
    expect(await stack.directory.browserFlow()).toBe('lavin-browser-admin-otp');
    expect(await browserLogin(web, breakGlass)).toEqual({ kind: 'otp-required' });
  });
});
